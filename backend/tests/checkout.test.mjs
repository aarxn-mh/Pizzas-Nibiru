import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { Server } from '../dist/models/server.js';
import { UserModel } from '../dist/models/user.model.js';
import { ProductModel } from '../dist/models/product.model.js';
import { CategoryModel } from '../dist/models/category.model.js';
import { CouponModel } from '../dist/models/coupon.model.js';
import { OrderModel } from '../dist/models/order.model.js';
import { normalizePurchaseSelection, calculatePurchase, evaluatePurchase, PurchaseError } from '../dist/helpers/purchase.helper.js';
import { validateClientRole } from '../dist/middlewares/validate-client-role.middleware.js';

// El driver directo inspecciona una base NUEVA antes de conectar Mongoose.
// Nunca leer .env, usar una base habitual ni borrar bases existentes.
const sourceUri = process.env.TEST_MONGODB_URI;
if (!sourceUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/pizzas_nibiru_register_test_[a-f0-9]+$/.test(sourceUri)) {
  throw new Error('TEST_MONGODB_URI debe apuntar a una base local nueva pizzas_nibiru_register_test_<hex>.');
}
const uri = sourceUri.replace('/pizzas_nibiru_register_test_', '/pizzas_nibiru_checkout_test_');
const databaseName = uri.slice(uri.lastIndexOf('/') + 1);
const secret = randomBytes(32), issuer = 'nibiru-checkout-test', audience = 'nibiru-checkout-api-test';
const root = '/api/checkout/quote', password = '  Nibiru demo  ';
const idA = 'abcdefabcdefabcdefabcd01', idB = 'abcdefabcdefabcdefabcd02';
const categoryId = new mongoose.Types.ObjectId(), couponId = new mongoose.Types.ObjectId();
const fixedNow = new Date('2027-01-15T00:00:00.000Z');
const dataCoupon = (changes = {}) => ({ code: 'NIBIRU10', description: 'Cupón de prueba', discountType: 'PERCENTAGE',
  valueUnits: 1000, minimumAmountCents: 0, active: true,
  startDate: new Date('2000-01-01T00:00:00.000Z'), endDate: new Date('2100-01-01T00:00:00.000Z'), ...changes });
const selection = (changes = {}) => ({ items: [{ productId: idA, quantity: 2 }, { productId: idB, quantity: 1 }], ...changes });
const single = (quantity = 1, changes = {}) => ({ items: [{ productId: idA, quantity }], ...changes });
const product = (changes = {}) => ({ productId: idA, categoryId: categoryId.toHexString(), name: 'Pizza de prueba',
  image: '/images/home/category-pizza.png', priceCents: 19990, ...changes });
const pureCoupon = changes => ({ couponId: couponId.toHexString(), data: dataCoupon(changes) });
let server, baseUrl, client, admin, clientToken, adminToken, originalUsers;
const invalid = [];

function fail(kind) { return error => error instanceof PurchaseError && error.kind === kind; }
function context(locals) {
  return { locals, statusCode: 200, body: undefined, headers: {}, setHeader(key, value) { this.headers[key] = value; },
    status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
}

describe('Checkout: selección, dinero y tiempo sin MongoDB', () => {
  it('normaliza IDs y código sin mutar la selección original', () => {
    const body = single(2, { couponCode: ' nibiru10 ' }); body.items[0].productId = idA.toUpperCase();
    assert.deepEqual(normalizePurchaseSelection(body), single(2, { couponCode: 'NIBIRU10' }));
    assert.equal(body.items[0].productId, idA.toUpperCase()); assert.equal(body.couponCode, ' nibiru10 ');
  });
  invalid.push(...[undefined, null, [], 'texto', 12, true, {}, { items: null }, { items: {} }, { items: [] },
    { items: [null] }, { items: [[]] }, { items: [{}] }, { items: [{ productId: idA }] },
    { items: [{ quantity: 1 }] }, { items: [{ productId: { $ne: null }, quantity: 1 }] },
    ...['', 'a'.repeat(23), 'g'.repeat(24), 'a'.repeat(25), ' ' + idA, 123].map(productId => ({ items: [{ productId, quantity: 1 }] })),
    ...[0, -1, 1.1, '2', null, true, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map(quantity => single(quantity)),
    ...['', 'ab', 'NI BIRU', 'NI_BIRU', 'NI-BIRU', 'ß123', 'ı123', 'ＮＩＢＩＲＵ', 'A'.repeat(31), null, 10, {}].map(couponCode => single(1, { couponCode })),
    ...['price', 'subtotal', 'discount', 'total', 'userId', 'role', 'available', '$where', 'deliveryType', '__proto__'].map(key =>
      JSON.parse(JSON.stringify(single()).slice(0, -1) + ',"' + key + '":1}')),
    { items: [{ productId: idA, quantity: 1, price: 1 }] },
    { items: [{ productId: idA, quantity: 1 }, { productId: idA.toUpperCase(), quantity: 2 }] },
    { items: [{ productId: idA, quantity: Number.MAX_SAFE_INTEGER }, { productId: idB, quantity: 1 }] },
  ]);
  invalid.forEach((body, index) => it('rechaza selección inválida #' + index, () => assert.equal(normalizePurchaseSelection(body), null)));
  it('acepta 100 líneas y rechaza 101; cantidades sin tope comercial artificial', () => {
    const items = Array.from({ length: 101 }, (_, i) => ({ productId: i.toString(16).padStart(24, '0'), quantity: 1 }));
    assert.equal(normalizePurchaseSelection({ items: items.slice(0, 100) }).items.length, 100);
    assert.equal(normalizePurchaseSelection({ items }), null);
    assert.equal(normalizePurchaseSelection(single(Number.MAX_SAFE_INTEGER)).items[0].quantity, Number.MAX_SAFE_INTEGER);
  });
  it('multiplica y acumula centavos exactos conservando los datos internos', () => {
    const result = calculatePurchase(selection(), [product(), product({ productId: idB, priceCents: 2995 })], null, fixedNow);
    assert.deepEqual(result.lines.map(line => line.lineSubtotalCents), [39980, 2995]);
    assert.equal(result.subtotalCents, 42975); assert.equal(result.discountCents, 0); assert.equal(result.totalCents, 42975);
    assert.equal(result.lines[0].categoryId, categoryId.toHexString()); assert.deepEqual(result.coupon, { status: 'NONE' });
    assert.equal(result.evaluatedAt.toISOString(), fixedNow.toISOString()); assert.notEqual(result.evaluatedAt, fixedNow);
  });
  for (const cents of [0, -1, 1.1, '100', NaN, Infinity, 9007199254740991]) {
    it('datos persistidos de precio inválido: ' + cents, () => assert.throws(() =>
      calculatePurchase(single(), [product({ priceCents: cents })], null, fixedNow), fail('INVALID_DATA')));
  }
  for (const changes of [{ name: '' }, { name: ' Pizza ' }, { image: 'https://example.com/x.png' }, { categoryId: 'incorrecto' }]) {
    it('rechaza información interna incompatible ' + JSON.stringify(changes), () => assert.throws(() =>
      calculatePurchase(single(), [product(changes)], null, fixedNow), fail('INVALID_DATA')));
  }
  it('comprueba exceso de rango en multiplicación y en suma', () => {
    assert.throws(() => calculatePurchase(single(Number.MAX_SAFE_INTEGER), [product()], null, fixedNow), fail('AMOUNT_OUT_OF_RANGE'));
    const amount = 4503599627370496;
    assert.throws(() => calculatePurchase(selection({ items: [{ productId: idA, quantity: 1 }, { productId: idB, quantity: 1 }] }),
      [product({ priceCents: amount }), product({ productId: idB, priceCents: amount })], null, fixedNow), fail('AMOUNT_OUT_OF_RANGE'));
  });
  it('rechaza un entero seguro sin representación monetaria exacta de línea', () => {
    assert.throws(() => calculatePurchase(single(9007199254740991), [product({ priceCents: 1 })], null, fixedNow), fail('AMOUNT_OUT_OF_RANGE'));
  });
  it('rechaza un subtotal seguro cuya conversión MXN pierde centavos', () => {
    assert.throws(() => calculatePurchase(selection({ items: [{ productId: idA, quantity: 1 }, { productId: idB, quantity: 1 }] }),
      [product({ priceCents: 9007199254740988 }), product({ productId: idB, priceCents: 3 })], null, fixedNow), fail('AMOUNT_OUT_OF_RANGE'));
  });
  for (const [name, changes, cents, expectedDiscount, expectedTotal] of [
    ['porcentaje', {}, 19990, 1999, 17991],
    ['empate de medio centavo hacia arriba', { valueUnits: 5000 }, 3, 2, 1],
    ['porcentaje aplicable que redondea a cero', { valueUnits: 1 }, 1, 0, 1],
    ['fijo limitado', { discountType: 'FIXED_AMOUNT', valueUnits: 50000 }, 19990, 19990, 0],
    ['100 por ciento', { valueUnits: 10000 }, 19990, 19990, 0],
    ['mínimo exacto', { minimumAmountCents: 19990 }, 19990, 1999, 17991],
  ]) it('cupón: ' + name, () => {
    const result = calculatePurchase(single(1, { couponCode: 'NIBIRU10' }), [product({ priceCents: cents })], pureCoupon(changes), fixedNow);
    assert.equal(result.coupon.status, 'APPLIED'); assert.equal(result.discountCents, expectedDiscount); assert.equal(result.totalCents, expectedTotal);
    assert.equal(result.coupon.couponId, couponId.toHexString()); assert.notEqual(result.coupon.data, changes);
  });
  for (const [name, changes, reason] of [
    ['inactivo', { active: false }, 'NOT_APPLICABLE'],
    ['inicio futuro', { startDate: new Date(fixedNow.getTime() + 1) }, 'NOT_APPLICABLE'],
    ['fin exclusivo', { endDate: fixedNow }, 'NOT_APPLICABLE'],
    ['mínimo incumplido', { minimumAmountCents: 19991 }, 'MINIMUM_AMOUNT'],
  ]) it('cupón rechazado: ' + name, () => {
    const result = calculatePurchase(single(1, { couponCode: 'NIBIRU10' }), [product()], pureCoupon(changes), fixedNow);
    assert.equal(result.coupon.status, 'REJECTED'); assert.equal(result.coupon.reason, reason);
    assert.equal(result.discountCents, 0); assert.equal(result.totalCents, result.subtotalCents);
  });
  it('inicio inclusivo, milisegundo previo al fin válido y mínimo cero', () => {
    for (const changes of [{ startDate: fixedNow }, { endDate: new Date(fixedNow.getTime() + 1) }, { minimumAmountCents: 0 }]) {
      assert.equal(calculatePurchase(single(1, { couponCode: 'NIBIRU10' }), [product()], pureCoupon(changes), fixedNow).coupon.status, 'APPLIED');
    }
  });
  it('cupón inexistente no se confunde con ausencia de código', () => {
    const result = calculatePurchase(single(1, { couponCode: 'NIBIRU10' }), [product()], null, fixedNow);
    assert.deepEqual(result.coupon, { status: 'REJECTED', code: 'NIBIRU10', reason: 'NOT_APPLICABLE', msg: 'El cupón no puede aplicarse en este momento.' });
  });
  for (const changes of [{ valueUnits: 0 }, { minimumAmountCents: -1 }, { active: 'true' }, { discountType: 'OTRO' },
    { endDate: new Date('invalid') }, { description: '' }, { code: 'OTRO123' }]) {
    it('cupón corrupto no es REJECTED: ' + JSON.stringify(changes), () => assert.throws(() =>
      calculatePurchase(single(1, { couponCode: 'NIBIRU10' }), [product()], pureCoupon(changes), fixedNow), fail('INVALID_DATA')));
  }
  it('comprueba descuento/total no representables y contexto de cálculo inconsistente', () => {
    assert.throws(() => calculatePurchase(single(1, { couponCode: 'NIBIRU10' }), [product({ priceCents: 9007199254740988 })],
      pureCoupon({ discountType: 'FIXED_AMOUNT', valueUnits: 1 }), fixedNow), fail('AMOUNT_OUT_OF_RANGE'));
    for (const products of [[], [product(), product()], [product({ productId: idB })]]) {
      assert.throws(() => calculatePurchase(single(), products, null, fixedNow), fail('INVALID_DATA'));
    }
    assert.throws(() => calculatePurchase({ items: [] }, [], null, fixedNow), fail('INVALID_REQUEST'));
    assert.throws(() => calculatePurchase(single(), [product()], null, new Date('invalid')), fail('INVALID_DATA'));
    assert.throws(() => calculatePurchase(single(), [product()], pureCoupon({}), fixedNow), fail('INVALID_DATA'));
  });
});

describe('Middleware de cliente con contexto confiable', () => {
  const user = { id: idA, firstName: 'Ana', lastName: 'Pérez', email: 'ana@example.com', phone: '123', role: 'CLIENT_ROLE' };
  for (const locals of [{}, { authUser: null }, { authUser: [] }, { authUser: user },
    { authUser: user, authTokenVersion: -1 }, { authUser: { ...user, id: 'invalido' }, authTokenVersion: 0 },
    { authUser: { ...user, phone: '' }, authTokenVersion: 0 }, { authUser: { ...user, role: 'DESCONOCIDO' }, authTokenVersion: 0 }]) {
    it('contexto inválido da 401: ' + JSON.stringify(locals), () => {
      const response = context(locals); let calls = 0;
      validateClientRole({ body: { role: 'CLIENT_ROLE' }, query: { role: 'CLIENT_ROLE' } }, response, () => calls++);
      assert.equal(response.statusCode, 401); assert.equal(calls, 0); assert.equal(response.headers['Cache-Control'], 'no-store');
      assert.equal(response.headers['WWW-Authenticate'], 'Bearer');
    });
  }
  it('cliente continúa; administrador recibe 403 sin confiar en roles del request', () => {
    for (const role of ['CLIENT_ROLE', 'ADMIN_ROLE']) {
      const response = context({ authUser: { ...user, role }, authTokenVersion: 0 }); let calls = 0;
      validateClientRole({ body: { role: 'CLIENT_ROLE' } }, response, () => calls++);
      assert.equal(response.statusCode, role === 'CLIENT_ROLE' ? 200 : 403); assert.equal(calls, role === 'CLIENT_ROLE' ? 1 : 0);
    }
  });
});

async function send(path = root, { method = 'POST', token = clientToken, body, raw, headers = {} } = {}) {
  const response = await fetch(baseUrl + path, { method, headers: {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers,
  }, ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text();
  if (path.startsWith('/api/checkout')) {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    for (const hidden of ['"_id"', '__v', 'priceCents', 'valueUnits', 'minimumAmountCents', 'passwordHash', 'tokenVersion', 'private-checkout-error']) {
      assert.ok(!JSON.stringify(data).includes(hidden), 'No filtrar: ' + hidden);
    }
    if (response.status >= 400 && typeof data === 'object') { assert.equal(data.ok, false); assert.equal(typeof data.msg, 'string'); }
  }
  return { status: response.status, data, response };
}
function assertDto(data) {
  assert.deepEqual(Object.keys(data).sort(), ['evaluatedAt', 'ok', 'quote']); assert.equal(data.ok, true);
  assert.equal(new Date(data.evaluatedAt).toISOString(), data.evaluatedAt);
  const quote = data.quote;
  assert.deepEqual(Object.keys(quote).sort(), ['coupon', 'currency', 'discount', 'items', 'subtotal', 'total']); assert.equal(quote.currency, 'MXN');
  for (const item of quote.items) assert.deepEqual(Object.keys(item).sort(), ['image', 'lineSubtotal', 'name', 'productId', 'quantity', 'unitPrice']);
  const fields = quote.coupon.status === 'NONE' ? ['status'] : quote.coupon.status === 'APPLIED' ?
    ['code', 'discountType', 'status', 'value'] : ['code', 'msg', 'reason', 'status'];
  assert.deepEqual(Object.keys(quote.coupon).sort(), fields);
}

describe('Cotización HTTP con MongoDB real aislado', { concurrency: false }, () => {
  before(async () => {
    const inspection = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try {
      await inspection.connect(); assert.equal((await inspection.db().listCollections().toArray()).length, 0, 'La base debe ser nueva.');
      assert.equal(mongoose.connection.readyState, 0);
    } finally { await inspection.close(); }
    process.env.JWT_SECRET = secret.toString('base64'); process.env.JWT_ISSUER = issuer;
    process.env.JWT_AUDIENCE = audience; process.env.JWT_TTL_SECONDS = '1800';
    process.env.MONGODB_URI = uri; process.env.PORT = '0'; process.env.CORS_ORIGIN = 'http://localhost:4200';
    server = await new Server().start(); baseUrl = `http://127.0.0.1:${server.address().port}`;
    for (const email of ['cliente-checkout@example.com', 'admin-checkout@example.com']) {
      assert.equal((await send('/api/auth/register', { token: null, body: { firstName: 'Ana', lastName: 'Pérez', email,
        phone: '123', password, confirmPassword: password } })).status, 201);
    }
    await UserModel.updateOne({ email: 'admin-checkout@example.com' }, { $set: { role: 'ADMIN_ROLE' }, $inc: { tokenVersion: 1 } });
    for (const isAdmin of [false, true]) {
      const result = await send('/api/auth/login', { token: null, body: { email: isAdmin ? 'admin-checkout@example.com' : 'cliente-checkout@example.com', password } });
      assert.equal(result.status, 200);
      if (isAdmin) { admin = result.data.user; adminToken = result.data.token; } else { client = result.data.user; clientToken = result.data.token; }
    }
    originalUsers = await UserModel.collection.find({}).toArray();
  });
  beforeEach(async () => {
    mock.restoreAll(); mock.timers.reset(); assert.equal(mongoose.connection.name, databaseName);
    for (const model of [ProductModel, CategoryModel, CouponModel, UserModel]) await model.collection.deleteMany({});
    await UserModel.collection.insertMany(originalUsers.map(user => ({ ...user })));
    await CategoryModel.create({ _id: categoryId, name: 'Categoría checkout', description: 'Prueba', image: '/images/home/category-pizza.png', active: true });
    await ProductModel.create([
      { _id: idA, name: 'Pizza de prueba', description: 'Primera pizza', priceCents: 19990, image: '/images/home/category-pizza.png', category: categoryId },
      { _id: idB, name: 'Pasta de prueba', description: 'Segunda selección', priceCents: 2995, image: '/images/home/category-pasta.png', category: categoryId },
    ]);
  });
  after(async () => {
    mock.restoreAll(); mock.timers.reset();
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    // Conservar los datos ficticios; no borrar bases ni detener procesos ajenos.
  });
  it('cliente obtiene DTO exacto, precios reales, imágenes y orden original', async () => {
    const body = selection(); body.items.reverse(); body.items[0].productId = idB.toUpperCase();
    const result = await send(root, { body }); assert.equal(result.status, 200); assertDto(result.data);
    assert.deepEqual(result.data.quote.items.map(item => item.productId), [idB, idA]);
    assert.deepEqual(result.data.quote.items.map(item => item.unitPrice), [29.95, 199.9]);
    assert.deepEqual(result.data.quote.items.map(item => item.lineSubtotal), [29.95, 399.8]);
    assert.equal(result.data.quote.subtotal, 429.75); assert.equal(result.data.quote.total, 429.75);
    assert.deepEqual(result.data.quote.coupon, { status: 'NONE' });
    assert.equal(result.data.quote.items[1].name, 'Pizza de prueba'); assert.equal(result.data.quote.items[1].image, '/images/home/category-pizza.png');
  });
  for (const kind of ['visitante', 'inválido', 'expirado', 'revocado', 'inactivo', 'administrador']) {
    it('autorización: ' + kind, async () => {
      let token = kind === 'visitante' ? null : kind === 'inválido' ? 'invalido' : kind === 'administrador' ? adminToken : clientToken;
      if (kind === 'expirado') token = jwt.sign({ tokenVersion: 0, iat: Math.floor(Date.now() / 1000) - 1900 }, secret,
        { algorithm: 'HS256', subject: client.id, issuer, audience, expiresIn: 1800 });
      if (kind === 'revocado') await UserModel.updateOne({ _id: client.id }, { $inc: { tokenVersion: 1 } });
      if (kind === 'inactivo') await UserModel.updateOne({ _id: client.id }, { $set: { active: false } });
      const result = await send(root, { token, body: single() }); assert.equal(result.status, kind === 'administrador' ? 403 : 401);
      assert.deepEqual(Object.keys(result.data).sort(), ['msg', 'ok']);
    });
  }
  it('encabezados de rol no alteran el contexto confiable', async () => {
    assert.equal((await send(root, { body: single(), headers: { 'X-Role': 'ADMIN_ROLE', 'X-User-Id': admin.id } })).status, 200);
    assert.equal((await send(root, { token: adminToken, body: single(), headers: { 'X-Role': 'CLIENT_ROLE' } })).status, 403);
  });
  for (const [index, body] of invalid.filter(body => body === undefined || JSON.stringify(body) !== undefined).entries()) {
    it('validación HTTP #' + index, async () => assert.equal((await send(root, { body })).status, 400));
  }
  for (const suffix of ['?role=CLIENT_ROLE', '?x=1&x=2', '?items[]=1', '?__proto__[x]=1', '?=1']) {
    it('rechaza query ' + suffix, async () => assert.equal((await send(root + suffix, { body: single() })).status, 400));
  }
  it('parser conserva 400, 413 y 415 y aplica no-store antes de fallar', async () => {
    for (const [raw, headers, expected] of [
      ['{', {}, 400], ['null', {}, 400], ['true', {}, 400],
      ['{}', { 'Content-Type': 'text/plain' }, 400],
      ['{}', { 'Content-Type': 'application/json; charset=desconocido' }, 415],
      ['{}', { 'Content-Encoding': 'desconocido' }, 415],
      [JSON.stringify({ items: [], extra: 'x'.repeat(110000) }), {}, 413],
    ]) assert.equal((await send(root, { raw, headers })).status, expected);
  });
  it('100 líneas son aceptadas y 101 rechazadas por el límite técnico', async () => {
    const items = Array.from({ length: 101 }, (_, i) => ({ productId: i.toString(16).padStart(24, '0'), quantity: 1 }));
    await ProductModel.create(items.slice(0, 100).map(item => ({ _id: item.productId, name: 'Producto ' + item.productId,
      description: 'Prueba de límite técnico', priceCents: 100, image: '/images/home/category-pizza.png', category: categoryId })));
    const accepted = await send(root, { body: { items: items.slice(0, 100) } });
    assert.equal(accepted.status, 200); assert.equal(accepted.data.quote.items.length, 100); assert.equal(accepted.data.quote.subtotal, 100);
    assert.equal((await send(root, { body: { items } })).status, 400);
  });
  for (const kind of ['inexistente', 'inactivo', 'agotado', 'categoría inactiva', 'categoría inexistente']) {
    it('incidencia genérica sin cotización parcial: ' + kind, async () => {
      if (kind === 'inexistente') await ProductModel.deleteOne({ _id: idA });
      if (kind === 'inactivo') await ProductModel.updateOne({ _id: idA }, { $set: { active: false } });
      if (kind === 'agotado') await ProductModel.updateOne({ _id: idA }, { $set: { available: false } });
      if (kind === 'categoría inactiva') await CategoryModel.updateOne({ _id: categoryId }, { $set: { active: false } });
      if (kind === 'categoría inexistente') await CategoryModel.deleteOne({ _id: categoryId });
      const result = await send(root, { body: selection() }); assert.equal(result.status, 409);
      assert.equal(result.data.code, 'CART_UNAVAILABLE'); assert.ok(!Object.hasOwn(result.data, 'quote'));
      assert.deepEqual(result.data.issues.map(issue => issue.productId), kind.startsWith('categoría') ? [idA, idB] : [idA]);
      for (const issue of result.data.issues) assert.deepEqual(issue, { productId: issue.productId, code: 'UNAVAILABLE', msg: 'El producto no está disponible para continuar.' });
    });
  }
  it('reporta varias líneas afectadas conservando orden', async () => {
    await ProductModel.updateMany({}, { $set: { available: false } });
    const body = selection(); body.items.reverse();
    assert.deepEqual((await send(root, { body })).data.issues.map(issue => issue.productId), [idB, idA]);
  });
  it('usa una consulta agrupada por modelo y no consulta un cupón ausente', async () => {
    const products = mock.method(ProductModel, 'find'); const categories = mock.method(CategoryModel, 'find'); const coupons = mock.method(CouponModel, 'findOne');
    assert.equal((await send(root, { body: selection() })).status, 200);
    assert.equal(products.mock.callCount(), 1); assert.equal(categories.mock.callCount(), 1); assert.equal(coupons.mock.callCount(), 0);
    assert.deepEqual(products.mock.calls[0].arguments[0], { _id: { $in: [idA, idB] }, active: true, available: true });
    assert.deepEqual(categories.mock.calls[0].arguments[0], { _id: { $in: [categoryId.toHexString()] }, active: true });
  });
  it('consulta exclusivamente el código normalizado y devuelve solo campos de cupón aplicados', async () => {
    await CouponModel.create(dataCoupon()); const coupons = mock.method(CouponModel, 'findOne');
    const result = await send(root, { body: selection({ couponCode: ' nibiru10 ' }) }); assert.equal(result.status, 200); assertDto(result.data);
    assert.equal(coupons.mock.callCount(), 1); assert.deepEqual(coupons.mock.calls[0].arguments[0], { code: 'NIBIRU10' });
    assert.deepEqual(result.data.quote.coupon, { status: 'APPLIED', code: 'NIBIRU10', discountType: 'PERCENTAGE', value: 10 });
    assert.equal(result.data.quote.discount, 42.98); assert.equal(result.data.quote.total, 386.77);
  });
  for (const [kind, changes] of [['inexistente', null], ['inactivo', { active: false }], ['programado', { startDate: new Date('2090-01-01T00:00:00.000Z') }],
    ['vencido', { endDate: new Date('2001-01-01T00:00:00.000Z') }], ['mínimo', { minimumAmountCents: 50000 }]]) {
    it('HTTP 200 con cupón rechazado: ' + kind, async () => {
      if (changes !== null) await CouponModel.create(dataCoupon(changes));
      const result = await send(root, { body: selection({ couponCode: 'NIBIRU10' }) }); assert.equal(result.status, 200); assertDto(result.data);
      assert.deepEqual(result.data.quote.coupon, { status: 'REJECTED', code: 'NIBIRU10', reason: kind === 'mínimo' ? 'MINIMUM_AMOUNT' : 'NOT_APPLICABLE',
        msg: kind === 'mínimo' ? 'El subtotal no alcanza el monto mínimo requerido por el cupón.' : 'El cupón no puede aplicarse en este momento.' });
      assert.equal(result.data.quote.discount, 0); assert.equal(result.data.quote.total, 429.75);
    });
  }
  it('controla hora única, inicio inclusivo y fin exclusivo en HTTP', async () => {
    const now = Date.now(); mock.timers.enable({ apis: ['Date'], now });
    await CouponModel.create(dataCoupon({ startDate: new Date(now), endDate: new Date(now + 1) }));
    let result = await send(root, { body: single(1, { couponCode: 'NIBIRU10' }) });
    assert.equal(result.data.quote.coupon.status, 'APPLIED'); assert.equal(result.data.evaluatedAt, new Date(now).toISOString());
    mock.timers.setTime(now + 1);
    result = await send(root, { body: single(1, { couponCode: 'NIBIRU10' }) });
    assert.equal(result.data.quote.coupon.status, 'REJECTED'); assert.equal(result.data.evaluatedAt, new Date(now + 1).toISOString());
  });
  it('total cero válido con 100% y con descuento fijo superior al subtotal', async () => {
    for (const changes of [{ valueUnits: 10000 }, { discountType: 'FIXED_AMOUNT', valueUnits: 50000 }]) {
      await CouponModel.deleteMany({}); await CouponModel.create(dataCoupon(changes));
      const result = await send(root, { body: single(1, { couponCode: 'NIBIRU10' }) }); assert.equal(result.status, 200); assertDto(result.data);
      assert.equal(result.data.quote.coupon.status, 'APPLIED'); assert.equal(result.data.quote.total, 0); assert.equal(result.data.quote.discount, 199.9);
    }
  });
  it('cantidades válidas con importe no representable producen 409 específico', async () => {
    const result = await send(root, { body: single(Number.MAX_SAFE_INTEGER) });
    assert.equal(result.status, 409); assert.equal(result.data.code, 'AMOUNT_OUT_OF_RANGE');
  });
  for (const [model, changes] of [[ProductModel, { priceCents: 1.1 }], [ProductModel, { name: '' }],
    [ProductModel, { image: '/no-permitida.png' }], [ProductModel, { category: 'invalida' }], [CouponModel, { valueUnits: 0 }],
    [CouponModel, { active: 'true' }], [CouponModel, { description: '' }]]) {
    it('datos persistidos corruptos dan 500: ' + model.modelName + JSON.stringify(changes), async () => {
      if (model === CouponModel) await CouponModel.create(dataCoupon());
      await model.collection.updateOne(model === ProductModel ? { _id: new mongoose.Types.ObjectId(idA) } : { code: 'NIBIRU10' }, { $set: changes });
      const result = await send(root, { body: single(1, { couponCode: 'NIBIRU10' }) }); assert.equal(result.status, 500);
      assert.deepEqual(Object.keys(result.data).sort(), ['msg', 'ok']);
    });
  }
  it('recalcula precios, valor y vigencia del cupón entre evaluaciones', async () => {
    await CouponModel.create(dataCoupon());
    assert.equal((await send(root, { body: single(1, { couponCode: 'NIBIRU10' }) })).data.quote.total, 179.91);
    await ProductModel.updateOne({ _id: idA }, { $set: { priceCents: 20000 } });
    assert.equal((await send(root, { body: single(1, { couponCode: 'NIBIRU10' }) })).data.quote.total, 180);
    await CouponModel.updateOne({ code: 'NIBIRU10' }, { $set: { valueUnits: 2000 } });
    assert.equal((await send(root, { body: single(1, { couponCode: 'NIBIRU10' }) })).data.quote.total, 160);
    await CouponModel.updateOne({ code: 'NIBIRU10' }, { $set: { endDate: new Date('2001-01-01T00:00:00.000Z') } });
    const result = await send(root, { body: single(1, { couponCode: 'NIBIRU10' }) });
    assert.equal(result.data.quote.coupon.status, 'REJECTED'); assert.equal(result.data.quote.total, 200);
  });
  it('revalida productos y categorías entre cotizaciones', async () => {
    assert.equal((await send(root, { body: single() })).status, 200);
    await ProductModel.updateOne({ _id: idA }, { $set: { active: false } }); assert.equal((await send(root, { body: single() })).status, 409);
    await ProductModel.updateOne({ _id: idA }, { $set: { active: true } });
    await CategoryModel.updateOne({ _id: categoryId }, { $set: { active: false } }); assert.equal((await send(root, { body: single() })).status, 409);
  });
  it('la evaluación reutilizable conserva referencias internas y llama al reloj una sola vez', async () => {
    await CouponModel.create({ _id: couponId, ...dataCoupon() }); let clockCalls = 0;
    const result = await evaluatePurchase(single(1, { couponCode: 'NIBIRU10' }), () => { clockCalls++; return fixedNow; });
    assert.equal(clockCalls, 1); assert.equal(result.coupon.couponId, couponId.toHexString()); assert.equal(result.lines[0].priceCents, 19990);
    assert.equal(result.coupon.data.valueUnits, 1000);
  });
  it('revocación durante la lectura no devuelve una cotización autorizada', async () => {
    const original = ProductModel.find;
    mock.method(ProductModel, 'find', function(...args) {
      const query = original.apply(this, args); const lean = query.lean.bind(query);
      query.lean = async (...options) => { const records = await lean(...options);
        await UserModel.updateOne({ _id: client.id }, { $inc: { tokenVersion: 1 } }); return records; };
      return query;
    });
    assert.equal((await send(root, { body: single() })).status, 401);
  });
  for (const [model, method, type] of [[ProductModel, 'find', 'network'], [CategoryModel, 'find', 'selection'],
    [CouponModel, 'findOne', 'network'], [ProductModel, 'find', 'unexpected']]) {
    it('error controlado ' + model.modelName + '/' + type, async () => {
      mock.method(model, method, () => { throw type === 'network' ? new mongoose.mongo.MongoNetworkError('private-checkout-error') :
        type === 'selection' ? new mongoose.mongo.MongoServerSelectionError('private-checkout-error', {}) : new Error('private-checkout-error'); });
      const result = await send(root, { body: single(1, { couponCode: 'NIBIRU10' }) });
      assert.equal(result.status, type === 'unexpected' ? 500 : 503);
    });
  }
  it('desconexión real de Mongoose conserva 503 del middleware JWT', async () => {
    await mongoose.disconnect();
    try { assert.equal((await send(root, { body: single() })).status, 503); }
    finally { await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 }); }
  });
  it('cotizar no crea colecciones ni modifica ningún documento', async () => {
    await CouponModel.create(dataCoupon());
    const snapshot = async () => {
      const collections = await mongoose.connection.db.listCollections().toArray();
      return Promise.all(collections.sort((a, b) => a.name.localeCompare(b.name)).map(async collection =>
        ({ name: collection.name, documents: await mongoose.connection.db.collection(collection.name).find({}).sort({ _id: 1 }).toArray() })));
    };
    // Un pedido previo no debe cambiar al cotizar, incluidos sus datos históricos.
    await OrderModel.create({ user: client.id, items: [{ product: idA, name: 'Pizza de prueba', image: '/images/home/category-pizza.png',
      quantity: 1, unitPriceCents: 19990, lineSubtotalCents: 19990 }], subtotalCents: 19990, discountCents: 0, totalCents: 19990,
      deliveryType: 'PICKUP', paymentMethod: 'CASH', status: 'PENDING', createdAt: new Date(), idempotencyKey: randomUUID(), requestHash: '0'.repeat(64) });
    const before = await snapshot();
    for (const body of [selection(), selection({ couponCode: 'NIBIRU10' }), selection({ couponCode: 'NOEXISTE' })]) {
      assert.equal((await send(root, { body })).status, 200);
    }
    assert.deepEqual(await snapshot(), before); assert.ok(!before.some(collection => /quotes|carts|reservations/i.test(collection.name)));
  });
  it('solo POST quote está registrado y health sigue disponible', async () => {
    assert.equal((await send(root, { method: 'GET' })).status, 404);
    assert.equal((await send('/api/checkout/orders', { body: single() })).status, 404);
    assert.equal((await send('/api/health', { method: 'GET', token: null })).status, 200);
  });
});
