import { before, beforeEach, after, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { Server } from '../dist/models/server.js';
import { UserModel } from '../dist/models/user.model.js';
import { ProductModel } from '../dist/models/product.model.js';
import { CategoryModel } from '../dist/models/category.model.js';
import { CouponModel } from '../dist/models/coupon.model.js';
import { OrderModel } from '../dist/models/order.model.js';
import { normalizeOrderRequest, orderRequestHash } from '../dist/helpers/order.helper.js';

const source = process.env.TEST_MONGODB_URI;
if (!source || !/^mongodb:\/\/127\.0\.0\.1:\d+\/pizzas_nibiru_register_test_[a-f0-9]+$/.test(source)) throw new Error('Se requiere una base local nueva y aislada.');
const uri = source.replace('/pizzas_nibiru_register_test_', '/pizzas_nibiru_order_test_');
const image = '/images/home/category-pizza.png';
let server, url, token, otherToken, adminToken, user, product, category, originalUsers;
async function send(path, body, bearer = token, headers = {}) {
  const r = await fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...headers }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json(), headers: r.headers };
}
async function intent(extra = {}) {
  const selection = { items: [{ productId: product.id, quantity: 2 }], ...(extra.couponCode ? { couponCode: extra.couponCode } : {}) };
  const quote = await send('/api/checkout/quote', selection); assert.equal(quote.status, 200);
  return { ...selection, deliveryType: 'PICKUP', paymentMethod: 'CASH', acceptedQuote: quote.data.quote, idempotencyKey: randomUUID(), ...extra };
}
const create = body => send('/api/orders', body);
const coupon = (changes = {}) => ({ code: 'NIBIRU10', description: 'Prueba', discountType: 'PERCENTAGE', valueUnits: 1000,
  minimumAmountCents: 0, active: true, startDate: new Date('2000-01-01T00:00:00.000Z'), endDate: new Date('2100-01-01T00:00:00.000Z'), ...changes });

describe('Pedidos: MongoDB real aislado', { concurrency: false }, () => {
  before(async () => {
    const inspection = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try { await inspection.connect(); assert.equal((await inspection.db().listCollections().toArray()).length, 0); }
    finally { await inspection.close(); }
    Object.assign(process.env, { MONGODB_URI: uri, PORT: '0', CORS_ORIGIN: 'http://localhost:4200', JWT_SECRET: randomBytes(32).toString('base64'), JWT_ISSUER: 'order-test', JWT_AUDIENCE: 'order-test-api', JWT_TTL_SECONDS: '1800' });
    server = await new Server().start(); url = `http://127.0.0.1:${server.address().port}`;
    for (const name of ['one', 'two', 'admin']) {
      const body = { firstName: 'Ana', lastName: 'Prueba', email: `${name}@example.com`, phone: '123', password: 'Nibiru prueba 123', confirmPassword: 'Nibiru prueba 123' };
      assert.equal((await send('/api/auth/register', body, null)).status, 201);
      if (name === 'admin') await UserModel.updateOne({ email: body.email }, { $set: { role: 'ADMIN_ROLE' } });
      const login = await send('/api/auth/login', { email: body.email, password: body.password }, null); assert.equal(login.status, 200);
      if (name === 'one') { token = login.data.token; user = login.data.user; }
      if (name === 'two') otherToken = login.data.token;
      if (name === 'admin') adminToken = login.data.token;
    }
    originalUsers = await UserModel.collection.find({}).toArray();
  });
  beforeEach(async () => {
    mock.restoreAll(); mock.timers.reset(); assert.equal(mongoose.connection.name, uri.split('/').at(-1));
    for (const model of [OrderModel, ProductModel, CategoryModel, CouponModel, UserModel]) await model.collection.deleteMany({});
    await UserModel.collection.insertMany(originalUsers.map(u => ({ ...u })));
    category = await CategoryModel.create({ name: 'Pizzas', description: 'Prueba', image, active: true });
    product = await ProductModel.create({ name: 'Pizza prueba', description: 'Demo', image, priceCents: 20000, category: category._id });
  });
  after(async () => { mock.restoreAll(); mock.timers.reset(); if (server) await new Promise(r => server.close(r)); await mongoose.disconnect(); });
  it('inicializa los índices antes de escuchar', async () => {
    const indexes = await OrderModel.collection.indexes();
    assert.ok(indexes.some(i => i.name === 'order_user_idempotency' && i.unique));
    assert.ok(indexes.some(i => i.key.user === 1 && i.key.createdAt === -1 && i.key._id === -1));
  });
  it('crea DTO explícito, fecha Express y subdocumentos sin _id', async () => {
    const before = Date.now(), r = await create(await intent()); assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.data).sort(), ['msg', 'ok', 'order']);
    assert.deepEqual(Object.keys(r.data.order).sort(), ['coupon','createdAt','currency','deliveryType','discount','id','items','paymentMethod','status','subtotal','total'].sort());
    assert.equal(r.data.order.status, 'PENDING'); assert.equal(r.data.order.total, 400);
    assert.ok(Date.parse(r.data.order.createdAt) >= before && Date.parse(r.data.order.createdAt) <= Date.now());
    const stored = await OrderModel.collection.findOne({}); assert.equal(stored.items[0]._id, undefined); assert.equal(stored.totalCents, 40000);
    for (const key of ['requestHash','idempotencyKey','tokenVersion','priceCents','valueUnits','__v','_id']) assert.ok(!JSON.stringify(r.data).includes(`"${key}"`));
  });
  for (const [label, modify] of [
    ['campo administrativo', b => { b.userId = user.id; }], ['estado', b => { b.status = 'CONFIRMED'; }], ['fecha', b => { b.createdAt = new Date().toISOString(); }],
    ['cantidad cadena', b => { b.items[0].quantity = '2'; }], ['dirección pickup', b => { b.address = ''; }], ['pago', b => { b.paymentMethod = 'CARD'; }],
    ['delivery sin dirección', b => { b.deliveryType = 'DELIVERY'; }], ['dirección 501', b => { b.deliveryType = 'DELIVERY'; b.address = '😀'.repeat(501); }],
    ['clave', b => { b.idempotencyKey = 'invalid'; }], ['campo anidado', b => { b.acceptedQuote.items[0].extra = 1; }],
    ['precio manipulado', b => { b.acceptedQuote.items[0].unitPrice = 1; }], ['total incoherente', b => { b.acceptedQuote.total = 1; }],
    ['cantidades distintas', b => { b.items[0].quantity = 3; }], ['cupón rechazado', b => { b.acceptedQuote.coupon = { status: 'REJECTED' }; }],
    ['descuento sin cupón', b => { b.acceptedQuote.discount = 1; b.acceptedQuote.total = 399; }],
  ]) it('400 sin escritura: ' + label, async () => { const b = await intent(); modify(b); assert.equal((await create(b)).status, 400); assert.equal(await OrderModel.countDocuments(), 0); });
  for (const [label, bearer, status] of [['visitante', () => null, 401], ['administrador', () => adminToken, 403], ['token inválido', () => 'invalid', 401]])
    it('autorización ' + label, async () => { const b = await intent(); assert.equal((await send('/api/orders', b, bearer())).status, status); assert.equal(await OrderModel.countDocuments(), 0); });
  it('rechaza consulta y conserva no-store/CORS', async () => {
    const b = await intent(); const r = await send('/api/orders?x=1', b, token, { Origin: 'http://localhost:4200' });
    assert.equal(r.status, 400); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('access-control-allow-origin'), 'http://localhost:4200');
  });
  it('acepta 500 puntos Unicode y normaliza dirección', async () => { const r = await create(await intent({ deliveryType: 'DELIVERY', address: '  ' + '😀'.repeat(500) + '  ' })); assert.equal(r.status, 201); assert.equal([...r.data.order.address].length, 500); });
  for (const changes of [{ valueUnits: 1000 }, { discountType: 'FIXED_AMOUNT', valueUnits: 1234 }, { valueUnits: 10000 }])
    it('descuento exacto ' + JSON.stringify(changes), async () => {
      await CouponModel.create(coupon(changes)); const r = await create(await intent({ couponCode: 'NIBIRU10' })); assert.equal(r.status, 201);
      assert.equal(r.data.order.discount, changes.valueUnits === 10000 ? 400 : changes.discountType === 'FIXED_AMOUNT' ? 12.34 : 40);
    });
  for (const changes of [{ available: false }, { active: false }]) it('producto no disponible ' + JSON.stringify(changes), async () => {
    const b = await intent(); await ProductModel.updateOne({ _id: product._id }, { $set: changes }); const r = await create(b); assert.equal(r.status, 409); assert.equal(r.data.code, 'CART_UNAVAILABLE'); assert.equal(r.data.issues.length, 1); assert.equal(await OrderModel.countDocuments(), 0);
  });
  it('categoría inactiva', async () => { const b = await intent(); await CategoryModel.updateOne({ _id: category._id }, { active: false }); assert.equal((await create(b)).data.code, 'CART_UNAVAILABLE'); });
  for (const changes of [{ priceCents: 21000 }, { name: 'Otro nombre' }, { image: '/images/home/category-pasta.png' }])
    it('detecta cambios de catálogo ' + JSON.stringify(changes), async () => { const b = await intent(); await ProductModel.updateOne({ _id: product._id }, { $set: changes }); const r = await create(b); assert.equal(r.status, 409); assert.equal(r.data.code, 'QUOTE_CHANGED'); assert.ok(r.data.quote); assert.ok(r.data.evaluatedAt); assert.equal(await OrderModel.countDocuments(), 0); });
  it('detecta precios compensados con igual total', async () => {
    const second = await ProductModel.create({ name: 'Segunda', description: 'Demo', image, priceCents: 10000, category: category._id });
    const b = await intent(); b.items = [{ productId: product.id, quantity: 1 }, { productId: second.id, quantity: 1 }]; b.acceptedQuote = (await send('/api/checkout/quote', { items: b.items })).data.quote;
    await ProductModel.updateOne({ _id: product._id }, { priceCents: 21000 }); await ProductModel.updateOne({ _id: second._id }, { priceCents: 9000 });
    const r = await create(b); assert.equal(r.data.code, 'QUOTE_CHANGED'); assert.equal(r.data.quote.total, b.acceptedQuote.total);
  });
  for (const changes of [{ active: false }, { endDate: new Date('2020-01-01T00:00:00.000Z') }, { minimumAmountCents: 50000 }])
    it('cupón rechazado sin pedido ' + JSON.stringify(changes), async () => { await CouponModel.create(coupon()); const b = await intent({ couponCode: 'NIBIRU10' }); await CouponModel.updateOne({ code: 'NIBIRU10' }, { $set: changes }); const r = await create(b); assert.equal(r.data.code, 'COUPON_REJECTED'); assert.equal(await OrderModel.countDocuments(), 0); });
  it('cupón modificado requiere confirmar', async () => { await CouponModel.create(coupon()); const b = await intent({ couponCode: 'NIBIRU10' }); await CouponModel.updateOne({ code: 'NIBIRU10' }, { valueUnits: 2000 }); assert.equal((await create(b)).data.code, 'QUOTE_CHANGED'); });
  it('normalización equivalente y propiedad JSON en otro orden recuperan el mismo pedido', async () => {
    await CouponModel.create(coupon()); const b = await intent({ couponCode: 'NIBIRU10' }); const first = await create(b);
    const equivalent = JSON.parse(JSON.stringify(b)); equivalent.items[0].productId = product.id.toUpperCase(); equivalent.idempotencyKey = b.idempotencyKey.toUpperCase(); equivalent.couponCode = ' nibiru10 ';
    equivalent.acceptedQuote.coupon.code = 'nibiru10'; equivalent.acceptedQuote.items[0].productId = product.id.toUpperCase();
    const r = await create(Object.fromEntries(Object.entries(equivalent).reverse())); assert.equal(r.status, 200); assert.deepEqual(r.data.order, first.data.order); assert.equal(await OrderModel.countDocuments(), 1);
    assert.equal(orderRequestHash(normalizeOrderRequest(b)), orderRequestHash(normalizeOrderRequest(equivalent)));
  });
  for (const kind of ['cantidad', 'dirección', 'cotización', 'cupón']) it('misma clave otra intención: ' + kind, async () => {
    const b = await intent(); await create(b); const changed = structuredClone(b);
    if (kind === 'cantidad') { changed.items[0].quantity = 1; changed.acceptedQuote = (await send('/api/checkout/quote', { items: changed.items })).data.quote; }
    if (kind === 'dirección') { changed.deliveryType = 'DELIVERY'; changed.address = 'Otra dirección'; }
    if (kind === 'cotización') changed.acceptedQuote.items[0].name = 'Otro';
    if (kind === 'cupón') { await CouponModel.create(coupon()); changed.couponCode = 'NIBIRU10'; changed.acceptedQuote = (await send('/api/checkout/quote', { items: changed.items, couponCode: changed.couponCode })).data.quote; }
    const r = await create(changed); assert.equal(r.status, 409); assert.equal(r.data.code, 'IDEMPOTENCY_CONFLICT'); assert.equal(await OrderModel.countDocuments(), 1);
  });
  it('solicitudes concurrentes insertan una vez', async () => { const b = await intent(); const results = await Promise.all(Array.from({ length: 8 }, () => create(b))); assert.equal(results.filter(r => r.status === 201).length, 1); assert.equal(results.filter(r => r.status === 200).length, 7); assert.equal(new Set(results.map(r => r.data.order.id)).size, 1); assert.equal(await OrderModel.countDocuments(), 1); });
  it('una clave en otra cuenta no recupera datos ajenos', async () => { const b = await intent(); const a = await create(b); const other = await send('/api/orders', b, otherToken); assert.equal(other.status, 201); assert.notEqual(other.data.order.id, a.data.order.id); });
  it('respuesta perdida se recupera sin revalidar catálogo y conserva todos los históricos', async () => {
    await CouponModel.create(coupon()); const b = await intent({ couponCode: 'NIBIRU10' }); const first = await create(b);
    await ProductModel.updateOne({ _id: product._id }, { priceCents: 99900, name: 'Cambiado', active: false }); await CategoryModel.updateOne({ _id: category._id }, { active: false });
    await CouponModel.updateOne({ code: 'NIBIRU10' }, { valueUnits: 9000, endDate: new Date('2020-01-01T00:00:00.000Z') });
    const retry = await create(b); assert.equal(retry.status, 200); assert.deepEqual(retry.data.order, first.data.order); const historical = await OrderModel.findOne(); await historical.validate();
  });
  it('revocación impide creación y recuperación', async () => { const b = await intent(); await create(b); await UserModel.updateOne({ _id: user.id }, { $inc: { tokenVersion: 1 } }); assert.equal((await create(b)).status, 401); assert.equal(await OrderModel.countDocuments(), 1); });
  it('no modifica otras colecciones', async () => {
    const models = [UserModel, ProductModel, CategoryModel, CouponModel]; const before = await Promise.all(models.map(m => m.collection.find({}).toArray()));
    assert.equal((await create(await intent())).status, 201); assert.deepEqual(await Promise.all(models.map(m => m.collection.find({}).toArray())), before);
  });
  it('fallo de guardado no muestra éxito y permite reintentar', async () => { const b = await intent(); const save = OrderModel.prototype.save; mock.method(OrderModel.prototype, 'save', async () => { throw new Error('simulado'); }); assert.equal((await create(b)).status, 500); mock.restoreAll(); assert.equal((await create(b)).status, 201); assert.equal(typeof save, 'function'); });
  it('respuesta perdida después de guardar conserva la misma compra', async () => { const b = await intent(); const save = OrderModel.prototype.save; mock.method(OrderModel.prototype, 'save', async function(...args) { await save.apply(this, args); throw new mongoose.mongo.MongoNetworkError('respuesta perdida simulada'); }); assert.equal((await create(b)).status, 503); mock.restoreAll(); assert.equal((await create(b)).status, 200); assert.equal(await OrderModel.countDocuments(), 1); });
  it('desconexión real devuelve 503', async () => { const b = await intent(); await mongoose.disconnect(); try { assert.equal((await create(b)).status, 503); } finally { await mongoose.connect(uri); } });
  it('revocación cerca de la escritura y recuperación', async () => {
    for (const existing of [false, true]) {
      await UserModel.updateOne({ _id: user.id }, { tokenVersion: 0 });
      const b = await intent(); if (existing) await create(b);
      const find = OrderModel.findOne;
      mock.method(OrderModel, 'findOne', function(...args) {
        const query = find.apply(this, args), exec = query.exec;
        query.exec = async function(...execArgs) { const result = await exec.apply(this, execArgs); await UserModel.updateOne({ _id: user.id }, { $inc: { tokenVersion: 1 } }); return result; };
        return query;
      });
      assert.equal((await create(b)).status, 401); mock.restoreAll();
    }
  });
  it('vencimiento entre evaluación y escritura no guarda', async () => {
    const now = Date.now(); await CouponModel.create(coupon({ endDate: new Date(now + 60000) }));
    const b = await intent({ couponCode: 'NIBIRU10' }); const find = UserModel.findById; let calls = 0;
    mock.method(UserModel, 'findById', function(...args) {
      const query = find.apply(this, args), exec = query.exec;
      query.exec = async function(...execArgs) { const result = await exec.apply(this, execArgs); if (++calls === 2) mock.timers.enable({ apis: ['Date'], now: now + 120000 }); return result; };
      return query;
    });
    const r = await create(b); assert.equal(r.status, 409); assert.equal(r.data.code, 'COUPON_REJECTED'); assert.equal(await OrderModel.countDocuments(), 0);
  });
  it('modelo rechaza estados iniciales, sumas, cadenas y campos adicionales', async () => {
    const r = await create(await intent()); const raw = await OrderModel.collection.findOne({ _id: new mongoose.Types.ObjectId(r.data.order.id) }); delete raw._id; delete raw.__v;
    for (const change of [{ status: 'CONFIRMED' }, { totalCents: 1 }, { discountCents: 1 }, { items: [] }, { subtotalCents: '40000' }]) await assert.rejects(new OrderModel({ ...raw, ...change }).validate());
    for (const change of [{ quantity: '2' }, { unitPriceCents: '20000' }, { image: '/bad.png' }, { lineSubtotalCents: 1 }]) await assert.rejects(new OrderModel({ ...raw, items: [{ ...raw.items[0], ...change }] }).validate());
    assert.throws(() => new OrderModel({ ...raw, extra: true })); await assert.rejects(new OrderModel({ ...raw, items: [{ ...raw.items[0], extra: true }] }).validate());
  });
});
