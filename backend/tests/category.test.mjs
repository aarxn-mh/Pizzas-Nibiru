import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { Server } from '../dist/models/server.js';
import { UserModel } from '../dist/models/user.model.js';
import { CategoryModel, CATEGORY_IMAGES, CATEGORY_COLLATION } from '../dist/models/category.model.js';
import { generateJWT } from '../dist/helpers/jwt.helper.js';
import { validateAdminRole } from '../dist/middlewares/validate-admin-role.middleware.js';
import { createCategory, updateCategory, deactivateCategory } from '../dist/controllers/category.controller.js';

// Misma protección que las suites existentes; una base distinta por suite y ejecución.
// No leer .env, no conectar a bases habituales y no borrar bases al terminar.
const sourceUri = process.env.TEST_MONGODB_URI;
if (!sourceUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/pizzas_nibiru_register_test_[a-f0-9]+$/.test(sourceUri)) {
  throw new Error('TEST_MONGODB_URI debe apuntar a una base local nueva pizzas_nibiru_register_test_<hex>.');
}
const uri = sourceUri.replace('/pizzas_nibiru_register_test_', '/pizzas_nibiru_category_test_');
const databaseName = uri.slice(uri.lastIndexOf('/') + 1);
const secret = randomBytes(32);
const password = '  Nibiru 🔭 demo ';
const issuer = 'nibiru-category-test';
const audience = 'nibiru-category-api-test';
const payload = (changes = {}) => ({
  name: 'Pizzas', description: 'El centro de nuestro universo', image: CATEGORY_IMAGES[3], ...changes,
});
const objectId = () => new mongoose.Types.ObjectId().toString();
let httpServer, baseUrl, admin, client, adminToken, clientToken, adminRaw, clientRaw;

async function send(path, { method = 'GET', token, body, raw, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (token) requestHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined || raw !== undefined) requestHeaders['Content-Type'] = 'application/json';
  const response = await fetch(baseUrl + path, {
    method, headers: requestHeaders, ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (path.startsWith('/api/admin/categories')) assert.equal(response.headers.get('cache-control'), 'no-store');
  const serialized = JSON.stringify(data);
  for (const hidden of ['passwordHash', 'tokenVersion', '__v', '"_id"', '$argon2', password, 'private-test-error']) {
    assert.ok(!serialized.includes(hidden), 'No filtrar datos internos: ' + hidden);
  }
  if (response.status >= 400) {
    assert.deepEqual(Object.keys(data).sort(), ['msg', 'ok']);
    assert.equal(data.ok, false); assert.equal(typeof data.msg, 'string');
  }
  return { status: response.status, data, response };
}

function assertDto(category) {
  assert.deepEqual(Object.keys(category).sort(), ['active', 'description', 'id', 'image', 'name']);
  assert.match(category.id, /^[a-f0-9]{24}$/);
  assert.equal(typeof category.active, 'boolean');
  assert.ok(CATEGORY_IMAGES.includes(category.image));
}

function contextResponse(locals = {}) {
  return {
    locals, statusCode: 200, headers: {}, body: undefined,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
  };
}

describe('Categorías y autorización administrativa en MongoDB real aislado', { concurrency: false }, () => {
  before(async () => {
    process.env.JWT_SECRET = secret.toString('base64');
    process.env.JWT_ISSUER = issuer;
    process.env.JWT_AUDIENCE = audience;
    process.env.JWT_TTL_SECONDS = '1800';
    // Comprobar antes de que Mongoose pueda crear automáticamente colecciones.
    const inspection = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try {
      await inspection.connect();
      assert.equal((await inspection.db().listCollections().toArray()).length, 0, 'La base debe ser nueva.');
    } finally { await inspection.close(); }
    process.env.PORT = '0';
    process.env.MONGODB_URI = uri;
    process.env.CORS_ORIGIN = 'http://localhost:4200';
    httpServer = await new Server().start();
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
    assert.equal(await CategoryModel.countDocuments(), 0, 'El arranque no debe insertar categorías.');
    for (const email of ['admin-demo@example.com', 'cliente-demo@example.com']) {
      const result = await send('/api/auth/register', { method: 'POST', body: {
        firstName: 'Demo', lastName: 'Categorías', email, phone: '123', password, confirmPassword: password,
      } });
      assert.equal(result.status, 201);
    }
    // Solo esta base aislada: promoción y revocación en una misma operación.
    await UserModel.updateOne({ email: 'admin-demo@example.com' }, { $set: { role: 'ADMIN_ROLE' }, $inc: { tokenVersion: 1 } });
    for (const [email, isAdmin] of [['admin-demo@example.com', true], ['cliente-demo@example.com', false]]) {
      const result = await send('/api/auth/login', { method: 'POST', body: { email, password } });
      assert.equal(result.status, 200);
      if (isAdmin) { admin = result.data.user; adminToken = result.data.token; }
      else { client = result.data.user; clientToken = result.data.token; }
    }
    adminRaw = await UserModel.collection.findOne({ _id: new mongoose.Types.ObjectId(admin.id) });
    clientRaw = await UserModel.collection.findOne({ _id: new mongoose.Types.ObjectId(client.id) });
  });

  beforeEach(async () => {
    mock.restoreAll();
    assert.equal(mongoose.connection.name, databaseName, 'Nunca limpiar otra base.');
    await CategoryModel.deleteMany({});
    await UserModel.collection.replaceOne({ _id: adminRaw._id }, adminRaw, { upsert: true });
    await UserModel.collection.replaceOne({ _id: clientRaw._id }, clientRaw, { upsert: true });
  });

  after(async () => {
    mock.restoreAll();
    if (httpServer) await new Promise(resolve => httpServer.close(resolve));
    await mongoose.disconnect();
  });

  it('no crea categorías al arrancar y permite una lista pública vacía sin JWT', async () => {
    const result = await send('/api/categories');
    assert.equal(result.status, 200); assert.deepEqual(result.data, { ok: true, categories: [] });
  });

  for (const [method, path] of [['GET', ''], ['GET', '/ID'], ['POST', ''], ['PATCH', '/ID'], ['DELETE', '/ID']]) {
    it(method + ' administrativo: visitante recibe 401 y cliente recibe 403', async () => {
      const suffix = path.replace('ID', objectId());
      for (const [token, status] of [[undefined, 401], [clientToken, 403]]) {
        const result = await send('/api/admin/categories' + suffix, {
          method, ...(token ? { token } : {}), ...(['POST', 'PATCH'].includes(method) ? { body: payload() } : {}),
        });
        assert.equal(result.status, status);
      }
      assert.equal(await CategoryModel.countDocuments(), 0);
    });
  }

  it('no existen escrituras públicas ni rutas administrativas alternativas', async () => {
    for (const [method, path] of [['POST', '/api/categories'], ['PATCH', '/api/categories/' + objectId()], ['DELETE', '/api/categories/' + objectId()]]) {
      const result = await fetch(baseUrl + path, { method, headers: { Authorization: `Bearer ${adminToken}` } });
      assert.equal(result.status, 404);
    }
    assert.equal(await CategoryModel.countDocuments(), 0);
  });

  for (const kind of ['inválido', 'expirado', 'revocado', 'rol añadido al JWT']) {
    it('rechaza JWT ' + kind, async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = kind === 'inválido' ? 'invalid' : kind === 'revocado' ? generateJWT(admin.id, 0) : jwt.sign({
        sub: admin.id, tokenVersion: 1, iss: issuer, aud: audience,
        iat: kind === 'expirado' ? now - 3600 : now,
        exp: kind === 'expirado' ? now - 1800 : now + 1800,
        ...(kind === 'rol añadido al JWT' ? { role: 'ADMIN_ROLE' } : {}),
      }, secret, { algorithm: 'HS256' });
      assert.equal((await send('/api/admin/categories', { method: 'POST', token, body: payload() })).status, 401);
      assert.equal(await CategoryModel.countDocuments(), 0);
    });
  }

  for (const action of ['inactivar', 'eliminar', 'revocar', 'degradar']) {
    it('consulta al usuario vigente tras ' + action + ' al administrador', async () => {
      if (action === 'eliminar') await UserModel.deleteOne({ _id: admin.id });
      else await UserModel.updateOne({ _id: admin.id }, action === 'inactivar' ? { $set: { active: false } } :
        action === 'revocar' ? { $inc: { tokenVersion: 1 } } : { $set: { role: 'CLIENT_ROLE' } });
      assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload() })).status,
        action === 'degradar' ? 403 : 401);
      assert.equal(await CategoryModel.countDocuments(), 0);
    });
  }

  it('promover con incremento de versión invalida el JWT de cliente anterior', async () => {
    await UserModel.updateOne({ _id: client.id }, { $set: { role: 'ADMIN_ROLE' }, $inc: { tokenVersion: 1 } });
    assert.equal((await send('/api/admin/categories', { token: clientToken })).status, 401);
    const login = await send('/api/auth/login', { method: 'POST', body: { email: client.email, password } });
    assert.equal(login.status, 200); assert.equal(login.data.user.role, 'ADMIN_ROLE');
    assert.equal((await send('/api/admin/categories', { token: login.data.token })).status, 200);
  });

  it('no obtiene permisos de body, query o parámetros', async () => {
    const result = await send('/api/admin/categories?role=ADMIN_ROLE', {
      method: 'POST', token: clientToken, body: { ...payload(), role: 'ADMIN_ROLE' },
    });
    assert.equal(result.status, 403); assert.equal(await CategoryModel.countDocuments(), 0);
  });

  it('validateAdminRole rechaza contextos ausentes o inesperados sin next', () => {
    for (const locals of [{}, { authUser: null }, { authUser: {} }, { authUser: admin },
      { authUser: Object.assign([], admin), authTokenVersion: 1 },
      { authUser: { ...admin, role: 'OTHER_ROLE' }, authTokenVersion: 1 },
      { authUser: { ...admin, id: 'pizza' }, authTokenVersion: 1 }, { authUser: admin, authTokenVersion: -1 }]) {
      const response = contextResponse(locals);
      let calls = 0;
      validateAdminRole({ body: { role: 'ADMIN_ROLE' } }, response, () => calls++);
      assert.equal(response.statusCode, 401); assert.equal(calls, 0);
    }
    const response = contextResponse({ authUser: client, authTokenVersion: 0 });
    let calls = 0;
    validateAdminRole({}, response, () => calls++);
    assert.equal(response.statusCode, 403); assert.equal(calls, 0);
    validateAdminRole({}, contextResponse({ authUser: admin, authTokenVersion: 1 }), () => calls++);
    assert.equal(calls, 1);
  });

  for (const [action, expected] of [['degradar', 403], ['inactivar', 401], ['revocar', 401], ['eliminar', 401]]) {
    it('segunda comprobación impide crear, editar y desactivar tras ' + action, async () => {
      const category = await CategoryModel.create(payload());
      if (action === 'eliminar') await UserModel.deleteOne({ _id: admin.id });
      else await UserModel.updateOne({ _id: admin.id }, action === 'degradar' ? { $set: { role: 'CLIENT_ROLE' } } :
        action === 'inactivar' ? { $set: { active: false } } : { $inc: { tokenVersion: 1 } });
      // Contexto anterior válido: simula el intervalo posterior a validateJWT.
      for (const [controller, body] of [[createCategory, payload({ name: 'Otra' })], [updateCategory, { name: 'Cambiada' }], [deactivateCategory, undefined]]) {
        const response = contextResponse({ authUser: admin, authTokenVersion: 1 });
        await controller({ body, query: {}, params: { id: category.id } }, response);
        assert.equal(response.statusCode, expected);
      }
      const current = await CategoryModel.findById(category.id);
      assert.equal(current.name, 'Pizzas'); assert.equal(current.active, true); assert.equal(await CategoryModel.countDocuments(), 1);
    });
  }

  it('los controladores de escritura también rechazan ausencia de contexto', async () => {
    for (const [controller, body] of [[createCategory, payload()], [updateCategory, { name: 'Otra' }], [deactivateCategory, undefined]]) {
      const response = contextResponse();
      await controller({ body, query: {}, params: { id: objectId() } }, response);
      assert.equal(response.statusCode, 401);
    }
    assert.equal(await CategoryModel.countDocuments(), 0);
  });

  it('revocación real entre los dos middlewares y el controlador HTTP impide guardar', async () => {
    const original = UserModel.findById.bind(UserModel);
    let calls = 0;
    mock.method(UserModel, 'findById', (...args) => {
      if (++calls !== 2) return original(...args);
      return {
        select() { return this; },
        async lean() {
          await UserModel.updateOne({ _id: admin.id }, { $inc: { tokenVersion: 1 } });
          return original(...args).select('active role +tokenVersion').lean();
        },
      };
    });
    assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload() })).status, 401);
    assert.equal(await CategoryModel.countDocuments(), 0);
  });

  it('crea con save, normaliza espacios, conserva presentación y devuelve DTO', async () => {
    const result = await send('/api/admin/categories', { method: 'POST', token: adminToken,
      body: payload({ name: '  Pizzas  ', description: '  El centro de nuestro universo  ' }) });
    assert.equal(result.status, 201); assert.equal(result.data.msg, 'Categoría creada correctamente.');
    assertDto(result.data.category); assert.equal(result.data.category.name, 'Pizzas');
    assert.equal(result.data.category.description, 'El centro de nuestro universo'); assert.equal(result.data.category.active, true);
    const stored = await CategoryModel.collection.findOne({ _id: new mongoose.Types.ObjectId(result.data.category.id) });
    assert.deepEqual(Object.keys(stored).sort(), ['__v', '_id', 'active', 'description', 'image', 'name']);
    assert.equal(stored.active, true); assert.equal(stored.name, 'Pizzas');
  });

  it('crea explícitamente inactiva, accesible solo para el administrador', async () => {
    const result = await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload({ active: false }) });
    assert.equal(result.status, 201); assert.equal(result.data.category.active, false);
    const id = result.data.category.id;
    assert.equal((await send('/api/categories/' + id)).status, 404);
    assert.equal((await send('/api/admin/categories/' + id, { token: adminToken })).status, 200);
  });

  it('el esquema exige los campos, aplica trim y strict:throw sin atributos nuevos', async () => {
    const category = new CategoryModel(payload({ name: '  Pizzas ', description: '  Prueba  ' }));
    assert.equal(category.name, 'Pizzas'); assert.equal(category.description, 'Prueba'); assert.equal(category.active, true);
    for (const field of ['name', 'description', 'image', 'active']) assert.equal(CategoryModel.schema.path(field).isRequired, true);
    for (const field of ['name', 'description']) {
      const invalid = new CategoryModel(payload({ [field]: '   ' }));
      await assert.rejects(invalid.validate(), error => error instanceof mongoose.Error.ValidationError && !!error.errors[field]);
    }
    assert.throws(() => new CategoryModel({ ...payload(), slug: 'pizza' }), mongoose.Error.StrictModeError);
    for (const field of ['slug', 'createdAt', 'updatedAt']) assert.equal(CategoryModel.schema.path(field), undefined);
    assert.equal(CategoryModel.collection.name, 'categories');
  });

  for (const field of ['name', 'description', 'image']) {
    it('rechaza ' + field + ' ausente, vacío o de tipo incorrecto sin persistencia', async () => {
      const missing = payload(); delete missing[field];
      const values = [missing, ...['', '   ', null, 12, false, [], {}, { $ne: null }].map(value => payload({ [field]: value }))];
      for (const body of values) assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body })).status, 400);
      assert.equal(await CategoryModel.countDocuments(), 0);
    });
  }

  it('rechaza active que no sea booleano real', async () => {
    for (const active of ['true', 'false', 0, 1, null, {}, []]) {
      assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload({ active }) })).status, 400);
    }
    assert.equal(await CategoryModel.countDocuments(), 0);
  });

  it('rechaza cuerpos ausentes, vacíos, arreglos, primitivos y JSON mal formado', async () => {
    for (const options of [{}, { body: {} }, { body: null }, { body: [] }, { raw: '42' }, { raw: '"texto"' }, { raw: '{"name":' }]) {
      assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, ...options })).status, 400);
    }
    assert.equal(await CategoryModel.countDocuments(), 0);
  });

  for (const field of ['id', '_id', '__v', 'role', 'tokenVersion', 'slug', 'createdAt', '$set', 'name.$ne', '__proto__']) {
    it('rechaza campo de creación no permitido: ' + field, async () => {
      const body = { ...payload(), [field]: 'prohibido' };
      assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body })).status, 400);
      assert.equal(await CategoryModel.countDocuments(), 0);
    });
  }

  it('admite las seis imágenes y las valida también en el esquema', async () => {
    for (const [i, image] of CATEGORY_IMAGES.entries()) {
      const result = await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload({ name: 'Imagen ' + i, image }) });
      assert.equal(result.status, 201); assert.equal(result.data.category.image, image);
      await new CategoryModel(payload({ image })).validate();
    }
  });

  it('rechaza imágenes ajenas, esquemas, rutas relativas, barras y codificaciones', async () => {
    for (const image of ['https://example.com/pizza.png', '//example.com/x', 'javascript:alert(1)', 'data:image/png;base64,AAAA',
      'file:///pizza.png', '/images/home/../category-pizza.png', '/images/home\\category-pizza.png',
      '/images/home/%63ategory-pizza.png', '/images/home/category-pizza.png?x=1', '/images/home/category-pizza.png#x',
      '/images/home/missing.png', ' /images/home/category-pizza.png ', '/IMAGES/home/category-pizza.png']) {
      assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload({ image }) })).status, 400);
      await assert.rejects(new CategoryModel(payload({ image })).validate(),
        error => error instanceof mongoose.Error.ValidationError && !!error.errors.image);
    }
    assert.equal(await CategoryModel.countDocuments(), 0);
  });

  it('lista con orden español determinista y filtra siempre active:true públicamente', async () => {
    await CategoryModel.create([payload({ name: 'Zeta' }), payload({ name: 'Alfa' }), payload({ name: 'Beta', active: false })]);
    const publicResult = await send('/api/categories');
    assert.deepEqual(publicResult.data.categories.map(c => c.name), ['Alfa', 'Zeta']);
    const adminResult = await send('/api/admin/categories', { token: adminToken });
    assert.deepEqual(adminResult.data.categories.map(c => c.name), ['Alfa', 'Beta', 'Zeta']);
    for (const category of adminResult.data.categories) assertDto(category);
    for (const active of ['true', 'false']) {
      const result = await send('/api/admin/categories?active=' + active, { token: adminToken });
      assert.equal(result.status, 200); assert.ok(result.data.categories.every(c => c.active === (active === 'true')));
      assert.equal(result.data.categories.length, active === 'true' ? 2 : 1);
    }
  });

  for (const query of ['active=true&active=false', 'active=true&active=true', 'active=TRUE', 'active=1', 'active=', 'active=null',
    'active[]=true', 'active[$ne]=true', 'role=ADMIN_ROLE', 'active=true&searchTerm=x', '$where=1']) {
    it('rechaza filtro administrativo inválido: ' + query, async () => {
      assert.equal((await send('/api/admin/categories?' + query, { token: adminToken })).status, 400);
    });
  }

  it('no permite alterar el filtro público mediante query', async () => {
    const inactive = await CategoryModel.create(payload({ active: false }));
    for (const path of ['/api/categories?active=false', '/api/categories?active=true', '/api/categories?searchTerm=x',
      '/api/categories/' + inactive.id + '?active=false']) assert.equal((await send(path)).status, 400);
    assert.equal((await send('/api/categories/' + inactive.id)).status, 404);
  });

  it('consulta por ID público y administrativo con DTO idéntico', async () => {
    const category = await CategoryModel.create(payload());
    const a = await send('/api/categories/' + category.id.toUpperCase());
    const b = await send('/api/admin/categories/' + category.id, { token: adminToken });
    assert.equal(a.status, 200); assert.equal(b.status, 200); assert.deepEqual(a.data, b.data); assertDto(a.data.category);
  });

  it('distingue ObjectId inválido de ID inexistente en todas las operaciones', async () => {
    const paths = ['/api/categories/', '/api/admin/categories/'];
    for (const prefix of paths) {
      const methods = prefix.includes('/admin/') ? ['GET', 'PATCH', 'DELETE'] : ['GET'];
      for (const method of methods) for (const id of ['pizza', 'x'.repeat(24), 'a'.repeat(23), 'a'.repeat(25), '123456789012', objectId()]) {
        const result = await send(prefix + id, { method, token: adminToken, ...(method === 'PATCH' ? { body: { name: 'Otra' } } : {}) });
        assert.equal(result.status, /^[a-f0-9]{24}$/i.test(id) ? 404 : 400);
      }
    }
    assert.equal(await CategoryModel.countDocuments(), 0);
  });

  it('crea realmente el índice único con collation española de nivel 2', async () => {
    const index = (await CategoryModel.collection.indexes()).find(index => index.key.name === 1);
    assert.equal(index.unique, true); assert.equal(index.collation.locale, 'es'); assert.equal(index.collation.strength, 2);
  });

  it('duplicados exactos, con espacios y mayúsculas reciben 409 aunque la categoría esté inactiva', async () => {
    await CategoryModel.create(payload({ active: false }));
    for (const name of ['Pizzas', 'PIZZAS', '  pizzas  ']) {
      assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload({ name }) })).status, 409);
    }
    assert.equal(await CategoryModel.countDocuments(), 1);
  });

  it('el índice conserva acentos como diferencias y las consultas por nombre usan la misma collation', async () => {
    await CategoryModel.create([payload({ name: 'Cafe' }), payload({ name: 'Café' })]);
    const found = await CategoryModel.findOne({ name: 'CAFÉ' }).collation(CATEGORY_COLLATION);
    assert.equal(found.name, 'Café'); assert.equal(await CategoryModel.countDocuments(), 2);
  });

  it('dos creaciones concurrentes obtienen 201 y 409 por E11000 real', async () => {
    const results = await Promise.all(['Pizzas', 'PIZZAS'].map(name => send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload({ name }) })));
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]); assert.equal(await CategoryModel.countDocuments(), 1);
  });

  it('actualiza parcialmente con opciones seguras y conserva los campos restantes', async () => {
    const category = await CategoryModel.create(payload());
    const original = CategoryModel.findOneAndUpdate.bind(CategoryModel);
    const spy = mock.method(CategoryModel, 'findOneAndUpdate', (...args) => original(...args));
    const result = await send('/api/admin/categories/' + category.id, { method: 'PATCH', token: adminToken, body: { description: '  Actualizada  ' } });
    assert.equal(result.status, 200); assert.equal(result.data.category.description, 'Actualizada');
    assert.equal(result.data.category.name, category.name); assert.equal(result.data.category.image, category.image);
    assert.deepEqual(spy.mock.calls[0].arguments[1], { $set: { description: 'Actualizada' } });
    assert.deepEqual(spy.mock.calls[0].arguments[2], { returnDocument: 'after', runValidators: true, upsert: false });
    assert.equal(await CategoryModel.countDocuments(), 1);
  });

  it('actualiza todos los campos y admite editar una categoría inactiva', async () => {
    const category = await CategoryModel.create(payload({ active: false }));
    const result = await send('/api/admin/categories/' + category.id, { method: 'PATCH', token: adminToken,
      body: { name: '  Pastas  ', description: '  Nueva descripción  ', image: CATEGORY_IMAGES[2], active: true } });
    assert.equal(result.status, 200); assert.deepEqual(result.data.category, {
      id: category.id, name: 'Pastas', description: 'Nueva descripción', image: CATEGORY_IMAGES[2], active: true,
    });
  });

  it('rechaza PATCH vacío o inválido por completo, sin aplicar la parte válida', async () => {
    const category = await CategoryModel.create(payload());
    for (const body of [{}, null, [], { name: 'Otra', active: 'false' }, { description: 'Válida', name: ' ' },
      { name: 'Otra', image: 'data:x' }, { name: 'Otra', _id: objectId() }, { $set: { active: true } },
      { image: null }, { description: [] }, { role: 'ADMIN_ROLE' }]) {
      assert.equal((await send('/api/admin/categories/' + category.id, { method: 'PATCH', token: adminToken, body })).status, 400);
    }
    const current = await CategoryModel.findById(category.id);
    assert.equal(current.name, category.name); assert.equal(current.description, category.description); assert.equal(current.active, true);
  });

  it('rechaza renombrar hacia otra categoría y permite guardar el mismo nombre', async () => {
    const [one, two] = await CategoryModel.create([payload(), payload({ name: 'Pastas' })]);
    assert.equal((await send('/api/admin/categories/' + two.id, { method: 'PATCH', token: adminToken, body: { name: 'PIZZAS' } })).status, 409);
    const same = await send('/api/admin/categories/' + one.id, { method: 'PATCH', token: adminToken, body: { name: 'Pizzas' } });
    assert.equal(same.status, 200); assert.equal(same.data.category.id, one.id); assert.equal(await CategoryModel.countDocuments(), 2);
    assert.equal((await CategoryModel.findById(two.id)).name, 'Pastas');
  });

  it('desactiva de forma idempotente y reactiva sin borrar ni cambiar ID', async () => {
    const category = await CategoryModel.create(payload());
    const physicalDelete = mock.method(CategoryModel, 'deleteOne', () => { throw new Error('No eliminar'); });
    const physicalMany = mock.method(CategoryModel, 'deleteMany', () => { throw new Error('No eliminar'); });
    const physicalById = mock.method(CategoryModel, 'findByIdAndDelete', () => { throw new Error('No eliminar'); });
    for (let i = 0; i < 2; i++) {
      const result = await send('/api/admin/categories/' + category.id, { method: 'DELETE', token: adminToken });
      assert.equal(result.status, 200); assert.equal(result.data.category.active, false); assert.equal(result.data.category.id, category.id);
    }
    assert.equal((await send('/api/categories/' + category.id)).status, 404);
    assert.deepEqual((await send('/api/categories')).data.categories, []);
    assert.equal((await send('/api/admin/categories/' + category.id, { token: adminToken })).status, 200);
    assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload() })).status, 409);
    const restored = await send('/api/admin/categories/' + category.id, { method: 'PATCH', token: adminToken, body: { active: true } });
    assert.equal(restored.status, 200); assert.equal(restored.data.category.id, category.id);
    assert.equal((await send('/api/categories/' + category.id)).status, 200);
    assert.equal(await CategoryModel.countDocuments(), 1);
    assert.equal(physicalDelete.mock.callCount() + physicalMany.mock.callCount() + physicalById.mock.callCount(), 0);
  });

  it('rechaza query y cuerpos en operaciones que no los admiten', async () => {
    const category = await CategoryModel.create(payload());
    for (const [method, path, body] of [['GET', '/api/admin/categories/' + category.id + '?active=false'],
      ['POST', '/api/admin/categories?active=true', payload()], ['PATCH', '/api/admin/categories/' + category.id + '?x=1', { active: false }],
      ['DELETE', '/api/admin/categories/' + category.id, { active: true }]]) {
      assert.equal((await send(path, { method, token: adminToken, body })).status, 400);
    }
    assert.equal((await CategoryModel.findById(category.id)).active, true);
  });

  for (const [label, errorFactory, expected] of [
    ['validación', () => new mongoose.Error.ValidationError(), 400],
    ['red', () => new mongoose.mongo.MongoNetworkError('private-test-error'), 503],
    ['selección de servidor', () => new mongoose.mongo.MongoServerSelectionError('private-test-error', {}), 503],
    ['inesperado', () => new Error('private-test-error'), 500],
  ]) {
    it('clasifica error de ' + label + ' en lectura y escrituras sin filtrar detalles', async () => {
      const category = await CategoryModel.create(payload());
      for (const [model, method, path, options] of [
        [CategoryModel, 'find', '/api/categories', {}],
        [CategoryModel, 'findOne', '/api/categories/' + category.id, {}],
        [CategoryModel, 'findById', '/api/admin/categories/' + category.id, { token: adminToken }],
        [CategoryModel.prototype, 'save', '/api/admin/categories', { method: 'POST', token: adminToken, body: payload({ name: 'Otra' }) }],
        [CategoryModel, 'findOneAndUpdate', '/api/admin/categories/' + category.id, { method: 'PATCH', token: adminToken, body: { name: 'Otra' } }],
        [CategoryModel, 'findOneAndUpdate', '/api/admin/categories/' + category.id, { method: 'DELETE', token: adminToken }],
      ]) {
        const spy = mock.method(model, method, () => { throw errorFactory(); });
        try { assert.equal((await send(path, options)).status, expected); } finally { spy.mock.restore(); }
      }
      assert.equal((await CategoryModel.findById(category.id)).name, 'Pizzas');
      assert.equal((await CategoryModel.findById(category.id)).active, true);
      assert.equal(await CategoryModel.countDocuments(), 1);
    });
  }

  it('clasifica fallos de la segunda consulta al administrador y no escribe', async () => {
    const original = UserModel.findById.bind(UserModel);
    let calls = 0;
    mock.method(UserModel, 'findById', (...args) => {
      if (++calls === 2) throw new mongoose.mongo.MongoNetworkError('private-test-error');
      return original(...args);
    });
    assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload() })).status, 503);
    assert.equal(await CategoryModel.countDocuments(), 0);
  });

  it('espera la inicialización del índice antes de escuchar y no escucha si falla', async () => {
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    const original = CategoryModel.init.bind(CategoryModel);
    const init = mock.method(CategoryModel, 'init', async () => { await blocked; return original(); });
    let listening = false;
    const starting = new Server().start().then(server => { listening = true; return server; });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(listening, false);
    release();
    const extra = await starting;
    await new Promise(resolve => extra.close(resolve));
    init.mock.restore();
    const fail = mock.method(CategoryModel, 'init', async () => { throw new Error('private-test-error'); });
    await assert.rejects(new Server().start(), { message: 'No se pudo inicializar el modelo de categorías y su índice de nombre.' });
    fail.mock.restore();
  });

  it('parser conserva 400 y 413, CORS permite CRUD y health/auth continúan disponibles', async () => {
    assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, raw: '{' })).status, 400);
    assert.equal((await send('/api/admin/categories', { method: 'POST', token: adminToken, body: payload({ description: 'x'.repeat(110000) }) })).status, 413);
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      const response = await fetch(baseUrl + '/api/admin/categories', { method: 'OPTIONS', headers: {
        Origin: 'http://localhost:4200', 'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'authorization,content-type',
      } });
      assert.equal(response.status, 204);
      assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:4200');
      assert.ok(response.headers.get('access-control-allow-methods').split(',').includes(method));
      assert.match(response.headers.get('access-control-allow-headers'), /authorization/i);
    }
    assert.equal((await send('/api/health')).status, 200);
    assert.equal((await send('/api/auth/me', { token: adminToken })).status, 200);
    assert.equal((await send('/api/auth/me', { method: 'PATCH', token: adminToken, body: { phone: '456' } })).status, 200);
  });

  it('desconexión real produce 503 y permite recuperarse sin escribir parcialmente', async () => {
    const category = await CategoryModel.create(payload());
    await mongoose.disconnect();
    try {
      assert.equal((await send('/api/categories')).status, 503);
      assert.equal((await send('/api/categories/' + category.id)).status, 503);
      assert.equal((await send('/api/admin/categories', { token: adminToken })).status, 503);
      const response = contextResponse({ authUser: admin, authTokenVersion: 1 });
      await createCategory({ body: payload(), params: {}, query: {} }, response);
      assert.equal(response.statusCode, 503);
    } finally { await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 }); }
    assert.equal(await CategoryModel.countDocuments(), 1);
    assert.equal((await send('/api/categories')).status, 200);
  });
});
