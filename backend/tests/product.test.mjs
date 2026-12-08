import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { Server } from '../dist/models/server.js';
import { UserModel } from '../dist/models/user.model.js';
import { CategoryModel } from '../dist/models/category.model.js';
import { ProductModel, PRODUCT_IMAGES, priceToCents, centsToPrice, isValidPriceCents } from '../dist/models/product.model.js';
import { generateJWT } from '../dist/helpers/jwt.helper.js';
import { createProduct, updateProduct, deactivateProduct } from '../dist/controllers/product.controller.js';

// Base exclusiva por suite y ejecución. Nunca leer .env ni usar una base habitual.
const sourceUri = process.env.TEST_MONGODB_URI;
if (!sourceUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/pizzas_nibiru_register_test_[a-f0-9]+$/.test(sourceUri)) {
  throw new Error('TEST_MONGODB_URI debe apuntar a una base local nueva pizzas_nibiru_register_test_<hex>.');
}
const uri = sourceUri.replace('/pizzas_nibiru_register_test_', '/pizzas_nibiru_product_test_');
const databaseName = uri.slice(uri.lastIndexOf('/') + 1);
const secret = randomBytes(32), issuer = 'nibiru-product-test', audience = 'nibiru-product-api-test';
const password = '  Nibiru 🔭 demo ';
let httpServer, baseUrl, admin, client, adminToken, clientToken, adminRaw, clientRaw, categories;
const objectId = () => new mongoose.Types.ObjectId();
const payload = (changes = {}) => ({
  name: 'Pizza de pepperoni', description: 'Pizza con queso y pepperoni.', price: 189,
  image: PRODUCT_IMAGES[0], categoryId: categories.active.id, ...changes,
});
const stored = (changes = {}) => ({
  name: 'Pizza de pepperoni', description: 'Pizza con queso y pepperoni.', priceCents: 18900,
  image: PRODUCT_IMAGES[0], category: categories.active._id, ...changes,
});

async function send(path, { method = 'GET', token, body, raw, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (token) requestHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined || raw !== undefined) requestHeaders['Content-Type'] = 'application/json';
  const response = await fetch(baseUrl + path, {
    method, headers: requestHeaders, ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (path.startsWith('/api/admin/products')) assert.equal(response.headers.get('cache-control'), 'no-store');
  for (const hidden of ['"_id"', '__v', 'priceCents', 'passwordHash', 'tokenVersion', '$argon2', password, 'private-product-error']) {
    assert.ok(!JSON.stringify(data).includes(hidden), 'No filtrar: ' + hidden);
  }
  if (response.status >= 400) {
    assert.deepEqual(Object.keys(data).sort(), ['msg', 'ok']); assert.equal(data.ok, false); assert.equal(typeof data.msg, 'string');
  }
  return { status: response.status, data, response };
}

function assertDto(product) {
  assert.deepEqual(Object.keys(product).sort(), ['active', 'available', 'categoryId', 'description', 'featured', 'id', 'image', 'name', 'price']);
  assert.match(product.id, /^[a-f\d]{24}$/); assert.match(product.categoryId, /^[a-f\d]{24}$/);
  assert.equal(typeof product.price, 'number'); assert.ok(product.price > 0);
  for (const field of ['active', 'available', 'featured']) assert.equal(typeof product[field], 'boolean');
}

function contextResponse(locals = {}) {
  return {
    locals, statusCode: 200, headers: {}, body: undefined,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
  };
}

describe('Productos, precios y referencias en MongoDB real aislado', { concurrency: false }, () => {
  before(async () => {
    process.env.JWT_SECRET = secret.toString('base64');
    process.env.JWT_ISSUER = issuer; process.env.JWT_AUDIENCE = audience; process.env.JWT_TTL_SECONDS = '1800';
    const inspection = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try {
      await inspection.connect();
      assert.equal((await inspection.db().listCollections().toArray()).length, 0, 'La base debe ser nueva y estar vacía antes de inicializar Mongoose.');
      assert.equal(mongoose.connection.readyState, 0);
    } finally { await inspection.close(); }
    process.env.MONGODB_URI = uri; process.env.PORT = '0'; process.env.CORS_ORIGIN = 'http://localhost:4200';
    httpServer = await new Server().start(); baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
    assert.equal(await ProductModel.countDocuments(), 0, 'No insertar productos automáticamente.');
    for (const email of ['admin-product@example.com', 'cliente-product@example.com']) {
      assert.equal((await send('/api/auth/register', { method: 'POST', body: {
        firstName: 'Demo', lastName: 'Productos', phone: '123', email, password, confirmPassword: password,
      } })).status, 201);
    }
    // Únicamente en esta base aislada; invalidar el JWT previo al cambiar rol.
    await UserModel.updateOne({ email: 'admin-product@example.com' }, { $set: { role: 'ADMIN_ROLE' }, $inc: { tokenVersion: 1 } });
    for (const [email, isAdmin] of [['admin-product@example.com', true], ['cliente-product@example.com', false]]) {
      const login = await send('/api/auth/login', { method: 'POST', body: { email, password } }); assert.equal(login.status, 200);
      if (isAdmin) { admin = login.data.user; adminToken = login.data.token; }
      else { client = login.data.user; clientToken = login.data.token; }
    }
    adminRaw = await UserModel.collection.findOne({ _id: new mongoose.Types.ObjectId(admin.id) });
    clientRaw = await UserModel.collection.findOne({ _id: new mongoose.Types.ObjectId(client.id) });
  });

  beforeEach(async () => {
    mock.restoreAll();
    assert.equal(mongoose.connection.name, databaseName, 'Nunca limpiar una base distinta.');
    await ProductModel.deleteMany({}); await CategoryModel.deleteMany({});
    await UserModel.collection.replaceOne({ _id: adminRaw._id }, adminRaw, { upsert: true });
    await UserModel.collection.replaceOne({ _id: clientRaw._id }, clientRaw, { upsert: true });
    const rows = await CategoryModel.create([
      { name: 'Pizzas', description: 'Categoría de prueba', image: PRODUCT_IMAGES[0] },
      { name: 'Pastas', description: 'Segunda categoría', image: PRODUCT_IMAGES[1] },
      { name: 'Inactiva', description: 'Categoría inactiva', image: PRODUCT_IMAGES[2], active: false },
    ]);
    categories = { active: rows[0], other: rows[1], inactive: rows[2] };
  });

  after(async () => {
    mock.restoreAll();
    if (httpServer) await new Promise(resolve => httpServer.close(resolve));
    await mongoose.disconnect();
    // Conservar bases de demostración; no eliminar bases habituales.
  });

  it('permite listas vacías públicas sin JWT y administrativas con ADMIN_ROLE', async () => {
    assert.deepEqual((await send('/api/products')).data, { ok: true, products: [] });
    assert.deepEqual((await send('/api/admin/products', { token: adminToken })).data, { ok: true, products: [] });
  });

  for (const [price, cents] of [[189, 18900], [189.50, 18950], [0.29, 29], [0.01, 1], [1e3, 100000], [1e-2, 1]]) {
    it('crea y persiste price ' + price + ' como ' + cents + ' centavos', async () => {
      const result = await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ price }) });
      assert.equal(result.status, 201); assert.equal(result.data.msg, 'Producto creado correctamente.'); assertDto(result.data.product);
      assert.equal(result.data.product.price, price); assert.equal(result.data.product.available, true);
      assert.equal(result.data.product.active, true); assert.equal(result.data.product.featured, false);
      const raw = await ProductModel.collection.findOne({ _id: new mongoose.Types.ObjectId(result.data.product.id) });
      assert.equal(raw.priceCents, cents); assert.equal(Object.hasOwn(raw, 'price'), false);
      assert.ok(raw.category instanceof mongoose.Types.ObjectId); assert.equal(raw.category.toString(), categories.active.id);
      assert.deepEqual(Object.keys(raw).sort(), ['__v', '_id', 'active', 'available', 'category', 'description', 'featured', 'image', 'name', 'priceCents']);
      assert.equal(priceToCents(price), cents); assert.equal(centsToPrice(cents), price);
    });
  }

  it('la conversión decimal rechaza tipos, no finitos, cero, negativos y precisiones inválidas sin redondear', () => {
    for (const price of [0, -0, -1, '189', '', null, undefined, true, {}, [], NaN, Infinity, -Infinity,
      0.001, 1.005, 2.675, 189.501, 0.1 + 0.2, Number.MIN_VALUE, Number.MAX_VALUE, 1e20]) assert.equal(priceToCents(price), null);
    for (const cents of [0, -1, 1.5, NaN, Infinity, '29', Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER]) {
      assert.equal(isValidPriceCents(cents), false); assert.throws(() => centsToPrice(cents));
    }
  });

  it('comprueba todos los centavos de 0.01 a 100 y límites de ida y vuelta', () => {
    for (let cents = 1; cents <= 10000; cents++) assert.equal(priceToCents(centsToPrice(cents)), cents);
    const limit = Number.MAX_SAFE_INTEGER - 1;
    assert.equal(priceToCents(centsToPrice(limit)), limit); assert.equal(isValidPriceCents(Number.MAX_SAFE_INTEGER), false);
    // JSON ya perdió esta diferencia: validar el Number recibido no recupera el texto.
    const parsed = JSON.parse('90071992547409.91');
    assert.equal(parsed, JSON.parse('90071992547409.90'));
    assert.equal(priceToCents(parsed), limit);
  });

  it('rechaza precios HTTP incorrectos, incluyendo desbordamiento JSON 1e400', async () => {
    for (const price of [0, -1, '189', null, true, {}, [], 0.001, 1.005, 0.1 + 0.2, Number.MAX_VALUE]) {
      assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ price }) })).status, 400);
    }
    const raw = JSON.stringify(payload()).replace('"price":189', '"price":1e400');
    assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, raw })).status, 400);
    assert.equal(await ProductModel.countDocuments(), 0);
  });

  it('protege priceCents y los demás atributos directamente en el esquema', async () => {
    for (const priceCents of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(new ProductModel(stored({ priceCents })).validate(), error => error instanceof mongoose.Error.ValidationError && !!error.errors.priceCents);
    }
    for (const field of ['name', 'description']) {
      await assert.rejects(new ProductModel(stored({ [field]: '   ' })).validate(), error => !!error.errors[field]);
    }
    for (const field of ['name', 'description', 'priceCents', 'image', 'category', 'active', 'available', 'featured']) assert.equal(ProductModel.schema.path(field).isRequired, true);
    assert.equal(ProductModel.schema.path('category').options.ref, 'Category'); assert.equal(CategoryModel.modelName, 'Category');
    for (const field of ['price', 'slug', 'createdAt', 'updatedAt', 'stock', 'ingredients', 'sizes']) assert.equal(ProductModel.schema.path(field), undefined);
    assert.throws(() => new ProductModel({ ...stored(), slug: 'pizza' }), mongoose.Error.StrictModeError);
    assert.equal(ProductModel.collection.name, 'products');
  });

  it('normaliza name y description, conserva booleanos explícitos y featured independiente', async () => {
    const result = await send('/api/admin/products', { method: 'POST', token: adminToken,
      body: payload({ name: '  Pizza  ', description: '  Descripción  ', available: false, active: false, featured: true }) });
    assert.equal(result.status, 201); assert.equal(result.data.product.name, 'Pizza'); assert.equal(result.data.product.description, 'Descripción');
    assert.equal(result.data.product.available, false); assert.equal(result.data.product.active, false); assert.equal(result.data.product.featured, true);
    assert.deepEqual((await send('/api/products')).data.products, []);
  });

  for (const field of ['name', 'description', 'price', 'image', 'categoryId']) {
    it('rechaza campo obligatorio ausente: ' + field, async () => {
      const body = payload(); delete body[field];
      assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body })).status, 400);
      assert.equal(await ProductModel.countDocuments(), 0);
    });
  }

  it('rechaza tipos, cadenas vacías, cuerpos ausentes o mal formados', async () => {
    for (const field of ['name', 'description']) for (const value of ['', '  ', null, false, 1, [], {}, { $ne: null }]) {
      assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ [field]: value }) })).status, 400);
    }
    for (const options of [{}, { body: {} }, { body: null }, { body: [] }, { raw: '42' }, { raw: '"texto"' }, { raw: '{' }]) {
      assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, ...options })).status, 400);
    }
    for (const field of ['active', 'available', 'featured']) for (const value of ['true', 'false', 0, 1, null, [], {}]) {
      assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ [field]: value }) })).status, 400);
    }
    assert.equal(await ProductModel.countDocuments(), 0);
  });

  for (const field of ['id', '_id', '__v', 'priceCents', 'category', 'role', 'tokenVersion', 'createdAt', 'slug', '$set', '$where', '__proto__', 'name.$ne']) {
    it('rechaza propiedad no permitida en POST y PATCH: ' + field, async () => {
      const product = await ProductModel.create(stored());
      assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: { ...payload(), [field]: 'prohibido' } })).status, 400);
      assert.equal((await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body: { name: 'No cambiar', [field]: 'prohibido' } })).status, 400);
      assert.equal((await ProductModel.findById(product.id)).name, product.name); assert.equal(await ProductModel.countDocuments(), 1);
    });
  }

  it('admite exactamente las tres imágenes en HTTP y en el esquema', async () => {
    assert.equal(PRODUCT_IMAGES.length, 3);
    for (const image of PRODUCT_IMAGES) {
      const result = await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ image }) });
      assert.equal(result.status, 201); assert.equal(result.data.product.image, image);
      await new ProductModel(stored({ image })).validate();
    }
    for (const image of ['https://example.com/pizza.png', '//example.com/x', 'javascript:x', 'data:x', 'file:///x',
      '/images/home/../category-pizza.png', '/images/home\\category-pizza.png', '/images/home/%63ategory-pizza.png',
      '/images/home/category-pizza.png?x=1', '/images/home/category-pizza.png#x', '/images/home/category-salads.png',
      '/images/home/missing.png', ' /images/home/category-pizza.png ', {}, [], null]) {
      assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ image }) })).status, 400);
      await assert.rejects(new ProductModel(stored({ image })).validate(), error => !!error.errors.image);
    }
  });

  it('permite nombres repetidos incluso concurrentes y solo crea el índice compuesto no único', async () => {
    const results = await Promise.all([payload(), payload({ name: 'PIZZA DE PEPPERONI' })].map(body => send('/api/admin/products', { method: 'POST', token: adminToken, body })));
    assert.deepEqual(results.map(result => result.status), [201, 201]);
    assert.notEqual(results[0].data.product.id, results[1].data.product.id);
    const indexes = await ProductModel.collection.indexes();
    assert.equal(indexes.length, 2); const index = indexes.find(index => index.key.category === 1);
    assert.deepEqual(index.key, { category: 1, active: 1 }); assert.notEqual(index.unique, true);
    assert.equal(indexes.some(index => index.key.name !== undefined), false);
  });

  it('crear exige una categoría existente y activa y valida el formato del ID', async () => {
    for (const categoryId of ['pizza', 'g'.repeat(24), 'a'.repeat(23), 123, {}, [], null]) {
      assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ categoryId }) })).status, 400);
    }
    assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ categoryId: objectId().toString() }) })).status, 400);
    assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ categoryId: categories.inactive.id }) })).status, 409);
    assert.equal(await ProductModel.countDocuments(), 0);
  });

  it('listado y detalle públicos ocultan inactivos y categorías inactivas o inexistentes, pero muestran agotados', async () => {
    const products = await ProductModel.create([
      stored({ name: 'Alfa', featured: true }), stored({ name: 'Beta', available: false }),
      stored({ name: 'Oculto', active: false, featured: true }), stored({ name: 'Categoría inactiva', category: categories.inactive._id, featured: true }),
      stored({ name: 'Sin categoría', category: objectId(), featured: true }),
    ]);
    const result = await send('/api/products'); assert.equal(result.status, 200);
    assert.deepEqual(result.data.products.map(product => product.name), ['Alfa', 'Beta']);
    for (const [i, product] of products.entries()) assert.equal((await send('/api/products/' + product.id)).status, i < 2 ? 200 : 404);
    assert.equal(result.data.products[1].available, false);
    const adminResult = await send('/api/admin/products', { token: adminToken }); assert.equal(adminResult.data.products.length, 5);
    for (const product of products) assert.equal((await send('/api/admin/products/' + product.id, { token: adminToken })).status, 200);
    adminResult.data.products.forEach(assertDto);
  });

  it('el listado público consulta categorías por lote usando $in, sin una consulta por producto', async () => {
    await ProductModel.create([stored(), stored({ name: 'Otro' }), stored({ name: 'Tercero', category: categories.other._id })]);
    const findCategory = CategoryModel.find.bind(CategoryModel), findProduct = ProductModel.find.bind(ProductModel);
    const cat = mock.method(CategoryModel, 'find', (...args) => findCategory(...args));
    const prod = mock.method(ProductModel, 'find', (...args) => findProduct(...args));
    const single = mock.method(CategoryModel, 'findById', () => { throw new Error('No consultar por cada producto'); });
    const result = await send('/api/products'); assert.equal(result.status, 200); assert.equal(result.data.products.length, 3);
    assert.equal(cat.mock.callCount(), 1); assert.equal(single.mock.callCount(), 0);
    const filter = prod.mock.calls[0].arguments[0]; assert.equal(filter.active, true);
    assert.deepEqual(filter.category.$in.map(id => id.toString()).sort(), [categories.active.id, categories.other.id].sort());
  });

  it('filtra públicamente por categoría sin exponer ocultos y devuelve vacío para un ID válido sin resultados', async () => {
    await ProductModel.create([stored(), stored({ category: categories.other._id }), stored({ category: categories.inactive._id })]);
    for (const [id, count] of [[categories.active.id, 1], [categories.other.id, 1], [categories.inactive.id, 0], [objectId().toString(), 0]]) {
      const result = await send('/api/products?category=' + id); assert.equal(result.status, 200); assert.equal(result.data.products.length, count);
    }
  });

  it('combina filtros administrativos mediante AND sin ocultar categorías inactivas', async () => {
    await ProductModel.create([
      stored(), stored({ active: false, available: false }), stored({ active: false, available: true }),
      stored({ category: categories.other._id, active: false, available: false }), stored({ category: categories.inactive._id, available: false }),
    ]);
    const all = await send('/api/admin/products', { token: adminToken }); assert.equal(all.data.products.length, 5);
    const result = await send('/api/admin/products?category=' + categories.active.id + '&active=false&available=false', { token: adminToken });
    assert.equal(result.status, 200); assert.equal(result.data.products.length, 1);
    assert.equal(result.data.products[0].categoryId, categories.active.id); assert.equal(result.data.products[0].active, false); assert.equal(result.data.products[0].available, false);
    assert.equal((await send('/api/admin/products?active=true', { token: adminToken })).data.products.length, 2);
    assert.equal((await send('/api/admin/products?available=false', { token: adminToken })).data.products.length, 3);
    assert.deepEqual((await send('/api/admin/products?category=' + objectId(), { token: adminToken })).data.products, []);
  });

  for (const query of ['active=true', 'available=false', 'featured=true', 'search=x', 'category=pizza', 'category=', 'category[]=x',
    'category[$ne]=x', 'category=' + 'a'.repeat(24) + '&category=' + 'a'.repeat(24)]) {
    it('rechaza parámetro público no admitido: ' + query, async () => { assert.equal((await send('/api/products?' + query)).status, 400); });
  }

  for (const query of ['active=1', 'active=TRUE', 'available=', 'available=null', 'active[]=true', 'available[$ne]=x', 'role=ADMIN_ROLE', 'featured=true',
    'active=true&active=true', 'available=false&available=true', 'category=pizza', 'category=' + 'a'.repeat(24) + '&category=' + 'b'.repeat(24)]) {
    it('rechaza parámetro administrativo inválido: ' + query, async () => { assert.equal((await send('/api/admin/products?' + query, { token: adminToken })).status, 400); });
  }

  it('ordena por nombre con collation española e ID para nombres equivalentes', async () => {
    const products = await ProductModel.create([stored({ name: 'pizzas' }), stored({ name: 'PIZZAS' }), stored({ name: 'Alfa' })]);
    for (const [path, token] of [['/api/products', undefined], ['/api/admin/products', adminToken]]) {
      const result = await send(path, { token }); assert.equal(result.data.products[0].name, 'Alfa');
      assert.deepEqual(result.data.products.slice(1).map(product => product.id), products.slice(0, 2).map(product => product.id).sort());
    }
  });

  it('distingue ID inválido de producto inexistente en GET, PATCH y DELETE', async () => {
    for (const [method, prefix] of [['GET', '/api/products/'], ['GET', '/api/admin/products/'], ['PATCH', '/api/admin/products/'], ['DELETE', '/api/admin/products/']]) {
      for (const id of ['pizza', 'g'.repeat(24), 'a'.repeat(23), 'a'.repeat(25), objectId().toString()]) {
        const result = await send(prefix + id, { method, token: adminToken, ...(method === 'PATCH' ? { body: { name: 'Otra' } } : {}) });
        assert.equal(result.status, /^[a-f\d]{24}$/i.test(id) ? 404 : 400);
      }
    }
    assert.equal(await ProductModel.countDocuments(), 0);
  });

  it('rechaza queries en detalles y escrituras y cuerpos en DELETE', async () => {
    const product = await ProductModel.create(stored());
    for (const [method, path, body] of [['GET', '/api/products/' + product.id + '?active=true'],
      ['GET', '/api/admin/products/' + product.id + '?category=' + categories.active.id], ['POST', '/api/admin/products?active=true', payload()],
      ['PATCH', '/api/admin/products/' + product.id + '?x=1', { active: false }], ['DELETE', '/api/admin/products/' + product.id, {}]]) {
      assert.equal((await send(path, { method, token: adminToken, body })).status, 400);
    }
    assert.equal((await ProductModel.findById(product.id)).active, true);
  });

  it('actualiza parcialmente el precio mediante $set y conserva los demás campos', async () => {
    const product = await ProductModel.create(stored()); const original = ProductModel.findOneAndUpdate.bind(ProductModel);
    const spy = mock.method(ProductModel, 'findOneAndUpdate', (...args) => original(...args));
    const result = await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body: { price: 0.29 } });
    assert.equal(result.status, 200); assert.equal(result.data.product.price, 0.29); assert.equal(result.data.product.name, product.name);
    const [filter, update, options] = spy.mock.calls[0].arguments;
    assert.equal(filter.category.toString(), categories.active.id); assert.deepEqual(update, { $set: { priceCents: 29 } });
    assert.deepEqual(options, { returnDocument: 'after', runValidators: true, upsert: false });
    assert.equal((await ProductModel.findById(product.id)).priceCents, 29); assert.equal(await ProductModel.countDocuments(), 1);
  });

  it('actualiza los ocho campos permitidos y reasigna a una categoría activa conservando el ID', async () => {
    const product = await ProductModel.create(stored());
    const body = payload({ name: '  Nueva  ', description: '  Nueva descripción  ', price: 189.50, image: PRODUCT_IMAGES[1],
      categoryId: categories.other.id, available: false, active: false, featured: true });
    const result = await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body });
    assert.equal(result.status, 200); assert.deepEqual(result.data.product, {
      id: product.id, name: 'Nueva', description: 'Nueva descripción', price: 189.5, image: PRODUCT_IMAGES[1],
      categoryId: categories.other.id, available: false, active: false, featured: true,
    });
    assert.equal(await ProductModel.countDocuments(), 1);
  });

  it('rechaza PATCH vacío o mezclado con valores inválidos sin cambios parciales', async () => {
    const product = await ProductModel.create(stored());
    for (const body of [{}, null, [], { name: 'No cambiar', price: 1.005 }, { name: 'No cambiar', categoryId: 'pizza' },
      { name: 'No cambiar', available: 'false' }, { name: 'No cambiar', description: ' ' }, { name: 'No cambiar', image: 'data:x' }]) {
      assert.equal((await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body })).status, 400);
    }
    assert.equal((await ProductModel.findById(product.id)).name, product.name); assert.equal((await ProductModel.findById(product.id)).priceCents, 18900);
  });

  it('permite valores iguales, cambiar disponibilidad y featured independientemente', async () => {
    const product = await ProductModel.create(stored());
    for (const body of [{ name: product.name, categoryId: categories.active.id.toUpperCase() }, { available: false }, { featured: true }]) {
      assert.equal((await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body })).status, 200);
    }
    const result = await send('/api/products/' + product.id); assert.equal(result.status, 200);
    assert.equal(result.data.product.available, false); assert.equal(result.data.product.active, true); assert.equal(result.data.product.featured, true);
  });

  it('conserva una categoría inactiva al editar o reactivar, incluso enviando el mismo categoryId', async () => {
    const product = await ProductModel.create(stored({ category: categories.inactive._id, active: false }));
    const result = await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken,
      body: { name: 'Actualizado', categoryId: categories.inactive.id.toUpperCase(), active: true, featured: true } });
    assert.equal(result.status, 200); assert.equal(result.data.product.categoryId, categories.inactive.id);
    assert.equal((await send('/api/products/' + product.id)).status, 404);
    assert.equal((await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body: { price: 0.29 } })).status, 200);
  });

  it('rechaza reasignación a categoría inactiva o inexistente', async () => {
    const product = await ProductModel.create(stored());
    for (const [categoryId, expected] of [[categories.inactive.id, 409], [objectId().toString(), 400]]) {
      assert.equal((await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body: { name: 'No cambiar', categoryId } })).status, expected);
    }
    assert.equal((await ProductModel.findById(product.id)).category.toString(), categories.active.id);
    assert.equal((await ProductModel.findById(product.id)).name, product.name);
  });

  it('consulta referencias inexistentes administrativamente y exige corregirlas para editar o reactivar', async () => {
    const orphan = await ProductModel.create(stored({ category: objectId(), active: false }));
    assert.equal((await send('/api/admin/products/' + orphan.id, { token: adminToken })).status, 200);
    for (const body of [{ name: 'Otra' }, { active: true }, { categoryId: orphan.category.toString() }]) {
      assert.equal((await send('/api/admin/products/' + orphan.id, { method: 'PATCH', token: adminToken, body })).status, 400);
    }
    const fixed = await send('/api/admin/products/' + orphan.id, { method: 'PATCH', token: adminToken, body: { categoryId: categories.other.id, active: true } });
    assert.equal(fixed.status, 200); assert.equal(fixed.data.product.id, orphan.id); assert.equal(fixed.data.product.categoryId, categories.other.id);
    assert.equal((await send('/api/products/' + orphan.id)).status, 200);
  });

  it('DELETE funciona con categoría inexistente, es idempotente y no altera available ni featured', async () => {
    const product = await ProductModel.create(stored({ category: objectId(), available: false, featured: true }));
    const deleted = mock.method(ProductModel, 'deleteOne', () => { throw Error('No eliminar'); });
    const many = mock.method(ProductModel, 'deleteMany', () => { throw Error('No eliminar'); });
    const byId = mock.method(ProductModel, 'findByIdAndDelete', () => { throw Error('No eliminar'); });
    for (let i = 0; i < 2; i++) {
      const result = await send('/api/admin/products/' + product.id, { method: 'DELETE', token: adminToken });
      assert.equal(result.status, 200); assert.equal(result.data.product.id, product.id); assert.equal(result.data.product.active, false);
      assert.equal(result.data.product.available, false); assert.equal(result.data.product.featured, true);
    }
    assert.equal(await ProductModel.countDocuments(), 1); assert.equal(deleted.mock.callCount() + many.mock.callCount() + byId.mock.callCount(), 0);
  });

  it('desactivar y reactivar una categoría no cambia estados de sus productos', async () => {
    const products = await ProductModel.create([stored({ available: false, featured: true }), stored({ name: 'Inactivo', active: false, featured: true })]);
    const original = await ProductModel.collection.find({}).sort({ _id: 1 }).toArray();
    assert.equal((await send('/api/admin/categories/' + categories.active.id, { method: 'DELETE', token: adminToken })).status, 200);
    assert.deepEqual((await send('/api/products')).data.products, []);
    assert.deepEqual(await ProductModel.collection.find({}).sort({ _id: 1 }).toArray(), original);
    assert.equal((await send('/api/admin/categories/' + categories.active.id, { method: 'PATCH', token: adminToken, body: { active: true } })).status, 200);
    const result = await send('/api/products'); assert.deepEqual(result.data.products.map(product => product.id), [products[0].id]);
    assert.equal(result.data.products[0].available, false); assert.equal(result.data.products[0].featured, true);
    assert.deepEqual(await ProductModel.collection.find({}).sort({ _id: 1 }).toArray(), original);
  });

  it('reactiva un producto mediante PATCH conservando el documento', async () => {
    const product = await ProductModel.create(stored({ featured: true }));
    assert.equal((await send('/api/admin/products/' + product.id, { method: 'DELETE', token: adminToken })).status, 200);
    assert.equal((await send('/api/products/' + product.id)).status, 404);
    const restored = await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body: { active: true } });
    assert.equal(restored.status, 200); assert.equal(restored.data.product.id, product.id); assert.equal(restored.data.product.featured, true);
    assert.equal((await send('/api/products/' + product.id)).status, 200); assert.equal(await ProductModel.countDocuments(), 1);
  });

  for (const [method, suffix] of [['GET', ''], ['GET', '/ID'], ['POST', ''], ['PATCH', '/ID'], ['DELETE', '/ID']]) {
    it(method + ' administrativo exige JWT y rechaza clientes con 403', async () => {
      const product = await ProductModel.create(stored()); const path = '/api/admin/products' + suffix.replace('ID', product.id);
      for (const [token, expected] of [[undefined, 401], [clientToken, 403]]) {
        const result = await send(path, { method, token, ...(['POST', 'PATCH'].includes(method) ? { body: payload() } : {}) });
        assert.equal(result.status, expected);
      }
      assert.equal(await ProductModel.countDocuments(), 1); assert.equal((await ProductModel.findById(product.id)).active, true);
    });
  }

  it('no hay escrituras públicas ni endpoints alternativos para eludir autorización', async () => {
    for (const [method, path] of [['POST', '/api/products'], ['PATCH', '/api/products/' + objectId()], ['DELETE', '/api/products/' + objectId()]]) {
      assert.equal((await fetch(baseUrl + path, { method, headers: { Authorization: `Bearer ${adminToken}` } })).status, 404);
    }
    assert.equal(await ProductModel.countDocuments(), 0);
  });

  for (const kind of ['inválido', 'expirado', 'revocado']) {
    it('rechaza JWT ' + kind + ' sin guardar', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = kind === 'inválido' ? 'invalid' : kind === 'revocado' ? generateJWT(admin.id, 0) : jwt.sign({
        sub: admin.id, tokenVersion: 1, iss: issuer, aud: audience, iat: now - 3600, exp: now - 1800,
      }, secret, { algorithm: 'HS256' });
      assert.equal((await send('/api/admin/products', { method: 'POST', token, body: payload() })).status, 401);
      assert.equal(await ProductModel.countDocuments(), 0);
    });
  }

  for (const action of ['degradar', 'inactivar', 'revocar', 'eliminar']) {
    it('ninguna escritura continúa tras ' + action + ' la cuenta antes de la segunda comprobación', async () => {
      const product = await ProductModel.create(stored());
      if (action === 'eliminar') await UserModel.deleteOne({ _id: admin.id });
      else await UserModel.updateOne({ _id: admin.id }, action === 'degradar' ? { $set: { role: 'CLIENT_ROLE' } } :
        action === 'inactivar' ? { $set: { active: false } } : { $inc: { tokenVersion: 1 } });
      for (const [controller, body] of [[createProduct, payload()], [updateProduct, { name: 'No cambiar' }], [deactivateProduct, undefined]]) {
        const response = contextResponse({ authUser: admin, authTokenVersion: 1 });
        await controller({ body, params: { id: product.id }, query: {} }, response); assert.equal(response.statusCode, action === 'degradar' ? 403 : 401);
      }
      assert.equal((await ProductModel.findById(product.id)).name, product.name); assert.equal((await ProductModel.findById(product.id)).active, true);
      assert.equal((await send('/api/admin/products', { token: adminToken })).status, action === 'degradar' ? 403 : 401);
      assert.equal(await ProductModel.countDocuments(), 1);
    });
  }

  it('rechaza ausencia de contexto y no permite elegir rol o cuenta por la solicitud', async () => {
    const product = await ProductModel.create(stored());
    for (const [controller, body] of [[createProduct, payload()], [updateProduct, { name: 'No cambiar' }], [deactivateProduct, undefined]]) {
      const response = contextResponse(); await controller({ body, params: { id: product.id }, query: {} }, response); assert.equal(response.statusCode, 401);
    }
    assert.equal((await send('/api/admin/products?role=ADMIN_ROLE', { method: 'POST', token: clientToken, body: { ...payload(), role: 'ADMIN_ROLE' } })).status, 403);
    assert.equal(await ProductModel.countDocuments(), 1);
  });

  it('revocación real entre validateJWT y la escritura HTTP impide crear', async () => {
    const original = UserModel.findById.bind(UserModel); let calls = 0;
    mock.method(UserModel, 'findById', (...args) => {
      if (++calls !== 2) return original(...args);
      return { select() { return this; }, async lean() {
        await UserModel.updateOne({ _id: admin.id }, { $inc: { tokenVersion: 1 } });
        return original(...args).select('active role +tokenVersion').lean();
      } };
    });
    assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload() })).status, 401);
    assert.equal(await ProductModel.countDocuments(), 0);
  });

  for (const action of ['desactivar', 'eliminar']) {
    it('segunda consulta detecta ' + action + ' la categoría antes de crear', async () => {
      const original = CategoryModel.findById.bind(CategoryModel); let calls = 0;
      mock.method(CategoryModel, 'findById', (...args) => {
        if (++calls !== 2) return original(...args);
        return { select() { return this; }, async lean() {
          if (action === 'eliminar') await CategoryModel.deleteOne({ _id: categories.active._id });
          else await CategoryModel.updateOne({ _id: categories.active._id }, { $set: { active: false } });
          return original(...args).select('active').lean();
        } };
      });
      assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload() })).status, action === 'eliminar' ? 400 : 409);
      assert.equal(await ProductModel.countDocuments(), 0);
    });
  }

  it('segunda consulta de categoría impide reasignar si el destino acaba de desactivarse', async () => {
    const product = await ProductModel.create(stored()); const original = CategoryModel.findById.bind(CategoryModel); let calls = 0;
    mock.method(CategoryModel, 'findById', (...args) => {
      if (++calls !== 2) return original(...args);
      return { select() { return this; }, async lean() {
        await CategoryModel.updateOne({ _id: categories.other._id }, { $set: { active: false } });
        return original(...args).select('active').lean();
      } };
    });
    assert.equal((await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body: { categoryId: categories.other.id } })).status, 409);
    assert.equal((await ProductModel.findById(product.id)).category.toString(), categories.active.id);
  });

  for (const requestKind of ['misma categoría inactiva', 'sin categoría', 'reasignación']) {
    it('la actualización condicional rechaza una relación anterior: ' + requestKind, async () => {
      const current = requestKind === 'misma categoría inactiva' ? categories.inactive : categories.active;
      const product = await ProductModel.create(stored({ category: current._id }));
      const original = ProductModel.findOneAndUpdate.bind(ProductModel);
      mock.method(ProductModel, 'findOneAndUpdate', (...args) => {
        const query = original(...args), lean = query.lean.bind(query);
        query.lean = async () => {
          await ProductModel.updateOne({ _id: product._id }, { $set: { category: categories.other._id } });
          return lean();
        };
        return query;
      });
      const body = { name: 'No cambiar', ...(requestKind === 'sin categoría' ? {} : { categoryId: requestKind === 'reasignación' ? categories.other.id : current.id }) };
      const result = await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body });
      assert.equal(result.status, 409); const raw = await ProductModel.findById(product.id);
      assert.equal(raw.category.toString(), categories.other.id); assert.equal(raw.name, product.name);
    });
  }

  it('si el producto desaparece antes de actualizar devuelve 404 sin crear otro', async () => {
    const product = await ProductModel.create(stored()); const original = ProductModel.findOneAndUpdate.bind(ProductModel);
    mock.method(ProductModel, 'findOneAndUpdate', (...args) => {
      const query = original(...args), lean = query.lean.bind(query);
      query.lean = async () => { await ProductModel.deleteOne({ _id: product._id }); return lean(); }; return query;
    });
    assert.equal((await send('/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body: { name: 'Otra' } })).status, 404);
    assert.equal(await ProductModel.countDocuments(), 0);
  });

  for (const [label, errorFactory, expected] of [
    ['validación', () => new mongoose.Error.ValidationError(), 400],
    ['red', () => new mongoose.mongo.MongoNetworkError('private-product-error'), 503],
    ['selección', () => new mongoose.mongo.MongoServerSelectionError('private-product-error', {}), 503],
    ['inesperado', () => new Error('private-product-error'), 500],
  ]) {
    it('clasifica errores de ' + label + ' sin escrituras parciales ni filtraciones', async () => {
      const product = await ProductModel.create(stored());
      for (const [model, method, path, options] of [
        [CategoryModel, 'find', '/api/products', {}],
        [ProductModel, 'find', '/api/admin/products', { token: adminToken }],
        [ProductModel, 'findOne', '/api/products/' + product.id, {}],
        [ProductModel, 'findById', '/api/admin/products/' + product.id, { token: adminToken }],
        [CategoryModel, 'findById', '/api/admin/products', { method: 'POST', token: adminToken, body: payload() }],
        [ProductModel.prototype, 'save', '/api/admin/products', { method: 'POST', token: adminToken, body: payload() }],
        [ProductModel, 'findOneAndUpdate', '/api/admin/products/' + product.id, { method: 'PATCH', token: adminToken, body: { name: 'Otra' } }],
        [ProductModel, 'findOneAndUpdate', '/api/admin/products/' + product.id, { method: 'DELETE', token: adminToken }],
      ]) {
        const spy = mock.method(model, method, () => { throw errorFactory(); });
        try { assert.equal((await send(path, options)).status, expected); } finally { spy.mock.restore(); }
      }
      assert.equal(await ProductModel.countDocuments(), 1); assert.equal((await ProductModel.findById(product.id)).active, true);
      assert.equal((await ProductModel.findById(product.id)).name, product.name);
    });
  }

  it('no expone un precio interno corrupto que no se puede representar en el DTO', async () => {
    const product = await ProductModel.create(stored());
    await ProductModel.collection.updateOne({ _id: product._id }, { $set: { priceCents: Number.MAX_SAFE_INTEGER } });
    assert.equal((await send('/api/products/' + product.id)).status, 500);
  });

  it('espera ProductModel.init antes de escuchar y rechaza su fallo sin filtrar detalles', async () => {
    let release; const blocked = new Promise(resolve => { release = resolve; });
    const original = ProductModel.init.bind(ProductModel);
    const init = mock.method(ProductModel, 'init', async () => { await blocked; return original(); });
    let listening = false; const starting = new Server().start().then(server => { listening = true; return server; });
    await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(listening, false); release();
    const extra = await starting; await new Promise(resolve => extra.close(resolve)); init.mock.restore();
    const fail = mock.method(ProductModel, 'init', async () => { throw Error('private-product-error'); });
    await assert.rejects(new Server().start(), { message: 'No se pudo inicializar el modelo de productos y sus índices.' }); fail.mock.restore();
  });

  it('conserva parser 400/413, CORS y rutas existentes', async () => {
    assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, raw: '{' })).status, 400);
    assert.equal((await send('/api/admin/products', { method: 'POST', token: adminToken, body: payload({ description: 'x'.repeat(110000) }) })).status, 413);
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      const response = await fetch(baseUrl + '/api/admin/products', { method: 'OPTIONS', headers: {
        Origin: 'http://localhost:4200', 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'authorization,content-type',
      } });
      assert.equal(response.status, 204); assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:4200');
      assert.ok(response.headers.get('access-control-allow-methods').split(',').includes(method));
      assert.match(response.headers.get('access-control-allow-headers'), /authorization/i);
    }
    assert.equal((await send('/api/health')).status, 200); assert.equal((await send('/api/auth/me', { token: adminToken })).status, 200);
    assert.equal((await send('/api/categories')).status, 200); assert.equal((await send('/api/admin/categories', { token: adminToken })).status, 200);
  });

  it('desconexión real produce 503, conserva documentos y permite recuperarse', async () => {
    const product = await ProductModel.create(stored()); await mongoose.disconnect();
    try {
      for (const path of ['/api/products', '/api/products/' + product.id, '/api/admin/products']) {
        assert.equal((await send(path, { token: adminToken })).status, 503);
      }
      const response = contextResponse({ authUser: admin, authTokenVersion: 1 });
      await deactivateProduct({ body: undefined, query: {}, params: { id: product.id } }, response); assert.equal(response.statusCode, 503);
    } finally { await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 }); }
    assert.equal(await ProductModel.countDocuments(), 1); assert.equal((await send('/api/products/' + product.id)).status, 200);
  });
});
