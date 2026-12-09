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

  async function get(path = '/api/orders', bearer = token) {
    const r = await fetch(url + path, { headers: bearer ? { Authorization: `Bearer ${bearer}` } : {} });
    return { status: r.status, data: await r.json(), headers: r.headers };
  }
  async function seedOrders(count, changes = {}) {
    const docs = Array.from({ length: count }, (_, i) => ({ _id: new mongoose.Types.ObjectId((i + 1).toString(16).padStart(24, '0')),
      user: new mongoose.Types.ObjectId(user.id), items: [{ product: product._id, name: product.name, image, quantity: 2, unitPriceCents: 20000, lineSubtotalCents: 40000 }],
      subtotalCents: 40000, discountCents: 0, totalCents: 40000, deliveryType: 'PICKUP', paymentMethod: 'CASH', status: 'PENDING',
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)), idempotencyKey: randomUUID(), requestHash: 'a'.repeat(64), ...changes }));
    if (docs.length) await OrderModel.collection.insertMany(docs); return docs;
  }
  it('GET vacío: contratos, página predeterminada y no-store', async () => {
    const r = await get(); assert.equal(r.status, 200); assert.deepEqual(r.data, { ok: true, orders: [], pagination: { page: 1, pageSize: 20, hasNext: false } });
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });
  for (const count of [19,20,21,40,41]) it('paginación estable de ' + count + ' pedidos', async () => {
    const docs = await seedOrders(count), all = [];
    mock.method(OrderModel, 'countDocuments', () => { throw Error('No contar para paginar'); });
    for (let page = 1; page <= Math.ceil(count / 20) + 1; page++) {
      const r = await get('/api/orders?page=' + page); assert.equal(r.status, 200);
      const expected = Math.min(20, Math.max(0, count - (page - 1) * 20)); assert.equal(r.data.orders.length, expected);
      assert.deepEqual(r.data.pagination, { page, pageSize: 20, hasNext: page * 20 < count }); all.push(...r.data.orders.map(o => o.id));
    }
    assert.deepEqual(all, docs.reverse().map(o => o._id.toHexString())); assert.equal(new Set(all).size, count);
  });
  it('desempata fechas por ObjectId descendente', async () => {
    const docs = await seedOrders(3, { createdAt: new Date('2026-01-01T00:00:00.000Z') }); const r = await get();
    assert.deepEqual(r.data.orders.map(o => o.id), docs.reverse().map(d => d._id.toHexString()));
  });
  for (const status of ['PENDING','CONFIRMED','PREPARING','READY','DELIVERED','CANCELLED']) it('filtra estado ' + status + ', propietario y página', async () => {
    const docs = await seedOrders(23, { status }); await seedOrders(0);
    const other = originalUsers.find(u => u.email === 'two@example.com');
    await OrderModel.collection.insertOne({ ...docs[0], _id: new mongoose.Types.ObjectId(), user: other._id, idempotencyKey: randomUUID() });
    await OrderModel.collection.insertOne({ ...docs[0], _id: new mongoose.Types.ObjectId(), status: status === 'PENDING' ? 'READY' : 'PENDING', idempotencyKey: randomUUID() });
    const r = await get('/api/orders?status=' + status + '&page=2'); assert.equal(r.status, 200); assert.equal(r.data.orders.length, 3);
    assert.ok(r.data.orders.every(o => o.status === status)); assert.deepEqual(r.data.orders.map(o => o.id), docs.slice(0,3).reverse().map(o => o._id.toHexString()));
  });
  it('detalle propio admite ID mayúscula y conserva DTO de creación', async () => {
    const created = await create(await intent({ deliveryType: 'DELIVERY', address: 'Calle ficticia 123' }));
    const r = await get('/api/orders/' + created.data.order.id.toUpperCase()); assert.equal(r.status, 200); assert.deepEqual(r.data, { ok: true, order: created.data.order });
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });
  it('propiedad: listado aislado y mismo 404 para pedido ajeno e inexistente', async () => {
    const b = await intent(), own = await create(b), other = await send('/api/orders', { ...b, idempotencyKey: randomUUID() }, otherToken);
    assert.deepEqual((await get()).data.orders.map(o => o.id), [own.data.order.id]); assert.deepEqual((await get('/api/orders', otherToken)).data.orders.map(o => o.id), [other.data.order.id]);
    const denied = await get('/api/orders/' + other.data.order.id), missing = await get('/api/orders/' + new mongoose.Types.ObjectId().toHexString());
    assert.equal(denied.status, 404); assert.equal(missing.status, 404); assert.deepEqual(denied.data, missing.data); assert.deepEqual(missing.data, { ok: false, msg: 'Pedido no encontrado.' });
  });
  for (const query of ['status=', 'status=Pendiente','status=UNKNOWN','status=PENDING&status=READY','status=PENDING&status=PENDING',
    'status[]=PENDING','status[$ne]=PENDING','userId=' + 'a'.repeat(24),'email=x','role=CLIENT_ROLE','q=x','pageSize=1','page=', 'page=0','page=-1',
    'page=1.0','page=1.5','page=1e2','page=01','page=+1','page=%201','page=1%20','page=NaN','page=Infinity','page=9007199254740992',
    'page=9007199254740991','page=450359962737051','page=1&page=2','page[]=1','page[$gt]=1']) it('GET rechaza consulta ' + query, async () => {
      const r = await get('/api/orders?' + query); assert.equal(r.status, 400); assert.deepEqual(Object.keys(r.data).sort(), ['msg','ok']);
    });
  for (const id of ['bad','a'.repeat(23),'a'.repeat(25),'g'.repeat(24),'%20' + 'a'.repeat(24)]) it('GET ID inválido ' + id, async () => assert.equal((await get('/api/orders/' + id)).status, 400));
  for (const query of ['page=1','status=PENDING','x=1','page=1&page=1']) it('detalle no admite ' + query, async () => assert.equal((await get('/api/orders/' + 'a'.repeat(24) + '?' + query)).status, 400));
  for (const path of ['/api/orders', '/api/orders/' + 'a'.repeat(24)]) {
    for (const [label, bearer, status] of [['visitante', () => null, 401],['inválido', () => 'invalid', 401],['administrador', () => adminToken, 403]])
      it('GET autorización ' + label + ' ' + path, async () => { const r = await get(path, bearer()); assert.equal(r.status, status); assert.equal(r.headers.get('cache-control'), 'no-store'); });
    for (const change of [{ active: false }, { tokenVersion: 1 }]) it('GET rechaza cuenta revocada ' + JSON.stringify(change) + path, async () => {
      await UserModel.updateOne({ _id: user.id }, { $set: change }); assert.equal((await get(path)).status, 401);
    });
    it('GET rechaza JWT expirado ' + path, async () => {
      mock.timers.enable({ apis: ['Date'], now: Date.now() + 1900000 }); assert.equal((await get(path)).status, 401);
    });
  }
  for (const scenario of ['list-empty','list-full','detail-own','detail-missing']) it('revalida cuenta después de leer: ' + scenario, async () => {
    const docs = scenario === 'list-full' || scenario === 'detail-own' ? await seedOrders(1) : [];
    const method = scenario.startsWith('list') ? 'find' : 'findOne', original = OrderModel[method];
    mock.method(OrderModel, method, function(...args) {
      const query = original.apply(this, args), exec = query.exec;
      query.exec = async function(...params) { const result = await exec.apply(this, params); await UserModel.updateOne({ _id: user.id }, { $inc: { tokenVersion: 1 } }); return result; }; return query;
    });
    const path = scenario.startsWith('list') ? '/api/orders' : '/api/orders/' + (docs[0]?._id.toHexString() ?? 'a'.repeat(24));
    const r = await get(path); assert.equal(r.status, 401); assert.deepEqual(Object.keys(r.data).sort(), ['msg','ok']);
  });
  it('históricos independientes de catálogo, cupón y perfil; total cero', async () => {
    await CouponModel.create(coupon({ valueUnits: 10000 })); const created = await create(await intent({ couponCode: 'NIBIRU10' }));
    await ProductModel.updateOne({ _id: product._id }, { name: 'Otro', priceCents: 99900, active: false, available: false }); await CategoryModel.updateOne({ _id: category._id }, { active: false });
    await CouponModel.updateOne({ code: 'NIBIRU10' }, { active: false, valueUnits: 1000, endDate: new Date('2020-01-01T00:00:00.000Z') });
    await UserModel.updateOne({ _id: user.id }, { firstName: 'Nombre nuevo', phone: '456' });
    for (const model of [ProductModel, CategoryModel, CouponModel]) for (const method of ['find','findOne','findById']) mock.method(model, method, () => { throw Error('No consultar catálogo'); });
    mock.method(OrderModel.prototype, 'validate', () => { throw Error('No validar documento completo'); });
    const r = await get('/api/orders/' + created.data.order.id); assert.equal(r.status, 200); assert.deepEqual(r.data.order, created.data.order);
    assert.equal(r.data.order.total, 0); assert.deepEqual((await get()).data.orders, [created.data.order]);
  });
  it('GET no realiza escrituras y proyecta sin campos privados', async () => {
    const created = await create(await intent());
    const snapshot = async () => { const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name).sort(); return Promise.all(names.map(async name => ({ name, docs: await mongoose.connection.db.collection(name).find({}).sort({ _id: 1 }).toArray() }))); };
    const before = await snapshot();
    for (const method of ['find','findOne']) { const original = OrderModel[method]; mock.method(OrderModel, method, function(...args) { const query = original.apply(this, args), exec = query.exec; query.exec = async function(...params) {
      const value = await exec.apply(this, params); for (const doc of Array.isArray(value) ? value : value ? [value] : []) {
        assert.equal(doc.idempotencyKey, undefined); assert.equal(doc.requestHash, undefined); assert.equal(doc.user, undefined);
      } return value; }; return query; }); }
    for (const path of ['/api/orders','/api/orders/' + created.data.order.id]) {
      const r = await get(path); assert.equal(r.status, 200); const dto = r.data.order ?? r.data.orders[0]; assert.deepEqual(dto, created.data.order);
      for (const key of ['idempotencyKey','requestHash','tokenVersion','_id','__v','reference','priceCents','valueUnits','user']) assert.ok(!JSON.stringify(r.data).includes('"' + key + '"'));
    }
    assert.deepEqual(await snapshot(), before);
  });
  for (const change of [{ totalCents: 1 },{ subtotalCents: '40000' },{ discountCents: 10 },{ items: [] },{ status: 'UNKNOWN' },{ createdAt: 'invalid' },{ paymentMethod: 'CARD' },{ address: 'No corresponde' }])
    it('datos internos inconsistentes producen 500: ' + JSON.stringify(change), async () => {
      const [doc] = await seedOrders(1); await OrderModel.collection.updateOne({ _id: doc._id }, { $set: change });
      for (const path of ['/api/orders', '/api/orders/' + doc._id.toHexString()]) { const r = await get(path); assert.equal(r.status, 500); assert.deepEqual(Object.keys(r.data).sort(), ['msg','ok']); }
    });
  for (const [method, path] of [['find','/api/orders'],['findOne','/api/orders/' + 'a'.repeat(24)]]) {
    for (const [label, error, status] of [['interno', new Error('detalle privado'),500],['red',new mongoose.mongo.MongoNetworkError('red simulada'),503]])
      it('GET fallo simulado ' + method + ' ' + label, async () => { mock.method(OrderModel, method, () => { throw error; }); const r = await get(path); assert.equal(r.status, status); assert.ok(!r.data.msg.includes('privado')); });
  }
  it('GET desconexión real de MongoDB', async () => {
    await mongoose.disconnect(); try { for (const path of ['/api/orders','/api/orders/' + 'a'.repeat(24)]) assert.equal((await get(path)).status, 503); }
    finally { await mongoose.connect(uri); }
  });
  for (const [change, status] of [[{ active: false },401],[{ role: 'ADMIN_ROLE' },403],[{ tokenVersion: null },401]]) {
    for (const method of ['find','findOne']) it('última comprobación ' + method + ' ' + JSON.stringify(change), async () => {
      const [doc] = await seedOrders(1), original = OrderModel[method];
      mock.method(OrderModel, method, function(...args) { const query = original.apply(this, args), exec = query.exec;
        query.exec = async function(...params) { const result = await exec.apply(this, params); await UserModel.collection.updateOne({ _id: new mongoose.Types.ObjectId(user.id) }, { $set: change }); return result; }; return query; });
      const r = await get(method === 'find' ? '/api/orders' : '/api/orders/' + doc._id.toHexString()); assert.equal(r.status, status); assert.equal(r.data.order, undefined); assert.equal(r.data.orders, undefined);
    });
  }
  for (const change of [{ quantity: 0 },{ quantity: '2' },{ unitPriceCents: 1 },{ lineSubtotalCents: 1 },{ product: 'invalid' },{ name: '' },{ image: '/invalid.png' }])
    it('rechaza línea histórica corrupta ' + JSON.stringify(change), async () => {
      const [doc] = await seedOrders(1); await OrderModel.collection.updateOne({ _id: doc._id }, { $set: { items: [{ ...doc.items[0], ...change }] } });
      assert.equal((await get('/api/orders/' + doc._id.toHexString())).status, 500);
    });
  it('valida descuento con términos históricos y rechaza inconsistencias del cupón', async () => {
    await CouponModel.create(coupon()); const created = await create(await intent({ couponCode: 'NIBIRU10' }));
    await OrderModel.collection.updateOne({ _id: new mongoose.Types.ObjectId(created.data.order.id) }, { $set: { 'coupon.valueUnits': 2000 } });
    assert.equal((await get('/api/orders/' + created.data.order.id)).status, 500);
  });

  async function cancel(id, bearer = token, options = {}) {
    const r = await fetch(url + '/api/orders/' + id + '/cancel' + (options.query ?? ''), { method: 'PATCH',
      headers: { ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}), ...options.headers }, ...(options.body === undefined ? {} : { body: options.body }) });
    return { status: r.status, data: await r.json(), headers: r.headers };
  }
  it('cancela únicamente status y repetir no vuelve a escribir', async () => {
    const b = await intent({ deliveryType: 'DELIVERY', address: 'Dirección histórica 123' }), created = await create(b), id = created.data.order.id;
    const before = await OrderModel.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });
    const r = await cancel(id.toUpperCase()); assert.equal(r.status, 200); assert.equal(r.data.msg, 'El pedido está cancelado.');
    assert.deepEqual(r.data.order, { ...created.data.order, status: 'CANCELLED' }); assert.equal(r.headers.get('cache-control'), 'no-store');
    const after = await OrderModel.collection.findOne({ _id: before._id }); assert.deepEqual(after, { ...before, status: 'CANCELLED' });
    mock.method(OrderModel, 'findOneAndUpdate', () => { throw Error('No escribir de nuevo'); });
    const repeated = await cancel(id); assert.equal(repeated.status, 200); assert.deepEqual(repeated.data, r.data);
    assert.deepEqual(await OrderModel.collection.findOne({ _id: before._id }), after); assert.equal(await OrderModel.countDocuments(), 1);
  });
  for (const status of ['CONFIRMED','PREPARING','READY','DELIVERED']) it('no cancela ' + status, async () => {
    const [doc] = await seedOrders(1, { status }); mock.method(OrderModel, 'findOneAndUpdate', () => { throw Error('No escribir'); });
    const r = await cancel(doc._id.toHexString()); assert.equal(r.status, 409); assert.equal(r.data.code, 'ORDER_NOT_CANCELLABLE'); assert.equal(r.data.order.status, status);
    assert.deepEqual(await OrderModel.collection.findOne({ _id: doc._id }), doc);
  });
  it('dos solicitudes concurrentes producen una sola transición efectiva', async () => {
    const [doc] = await seedOrders(1), original = OrderModel.findOneAndUpdate; let writes = 0;
    mock.method(OrderModel, 'findOneAndUpdate', function(...args) {
      assert.deepEqual(args[0], { _id: doc._id.toHexString(), user: user.id, status: 'PENDING' }); assert.deepEqual(args[1], { $set: { status: 'CANCELLED' } });
      assert.deepEqual(args[2], { returnDocument: 'after', runValidators: true, upsert: false });
      const query = original.apply(this, args), exec = query.exec; query.exec = async function(...params) { const result = await exec.apply(this, params); if (result) ++writes; return result; }; return query;
    });
    const results = await Promise.all([cancel(doc._id.toHexString()),cancel(doc._id.toHexString())]);
    assert.deepEqual(results.map(r => r.status), [200,200]); assert.deepEqual(results[0].data, results[1].data); assert.equal(writes, 1);
  });
  for (const target of ['CONFIRMED','CANCELLED','PENDING','missing']) it('clasifica carrera de actualización sin coincidencia: ' + target, async () => {
    const [doc] = await seedOrders(1); let attempts = 0; const original = OrderModel.findOneAndUpdate;
    mock.method(OrderModel, 'findOneAndUpdate', function(...args) { const query = original.apply(this, args); query.exec = async () => {
      ++attempts;
      if (target === 'missing') await OrderModel.collection.deleteOne({ _id: doc._id });
      else if (target !== 'PENDING') await OrderModel.collection.updateOne({ _id: doc._id }, { $set: { status: target } });
      return null;
    }; return query; });
    const r = await cancel(doc._id.toHexString()); assert.equal(r.status, target === 'missing' ? 404 : target === 'CANCELLED' ? 200 : 409); assert.equal(attempts, 1);
    if (target === 'PENDING') assert.match(r.data.msg, /cambio concurrente/);
    if (r.status === 409) { assert.equal(r.data.code, 'ORDER_NOT_CANCELLABLE'); assert.equal(r.data.order.status, target); }
  });
  it('pedido ajeno e inexistente comparten el mismo 404', async () => {
    const [doc] = await seedOrders(1); const other = await cancel(doc._id.toHexString(), otherToken), absent = await cancel(new mongoose.Types.ObjectId().toHexString());
    assert.equal(other.status,404); assert.equal(absent.status,404); assert.deepEqual(other.data,absent.data); assert.deepEqual(other.data,{ok:false,msg:'Pedido no encontrado.'});
    assert.equal((await OrderModel.collection.findOne({_id:doc._id})).status,'PENDING');
  });
  for (const id of ['bad','a'.repeat(23),'a'.repeat(25),'g'.repeat(24),'%20'+'a'.repeat(24)]) it('cancelación rechaza ID ' + id, async () => assert.equal((await cancel(id)).status,400));
  for (const [label, contentType, body] of [['objeto','application/json','{}'],['null JSON','application/json','null'],['arreglo','application/json','[]'],
    ['cadena JSON','application/json','"texto"'],['numero JSON','application/json','1'],['texto ignorado','text/plain','null'],['objeto ignorado','text/plain','{}'],
    ['estado','application/json','{"status":"CANCELLED"}'],['usuario','application/json','{"userId":"otro"}'],['formulario','application/x-www-form-urlencoded','status=CANCELLED']])
    it('cancelación rechaza contenido: ' + label, async () => { const [doc] = await seedOrders(1); const r = await cancel(doc._id.toHexString(),token,{headers:{'Content-Type':contentType},body}); assert.equal(r.status,400); assert.equal((await OrderModel.collection.findOne({_id:doc._id})).status,'PENDING'); });
  for (const query of ['?x=1','?status=CANCELLED','?page=1','?x=1&x=2','?userId=otro']) it('cancelación rechaza consulta ' + query, async () => { const [doc] = await seedOrders(1); assert.equal((await cancel(doc._id.toHexString(),token,{query})).status,400); });
  it('cancelación acepta contenido HTTP vacío con Content-Length 0', async () => {
    const [doc] = await seedOrders(1); assert.equal((await cancel(doc._id.toHexString(),token,{headers:{'Content-Type':'application/json','Content-Length':'0'}})).status,200);
  });
  it('conserva errores 413 y 415 del parser y no-store', async () => {
    const [doc] = await seedOrders(1);
    for (const [headers,body,status] of [[{'Content-Type':'application/json'},JSON.stringify({text:'a'.repeat(110000)}),413],[{'Content-Type':'application/json','Content-Encoding':'unsupported'},'{}',415]]) {
      const r = await cancel(doc._id.toHexString(),token,{headers,body}); assert.equal(r.status,status); assert.equal(r.headers.get('cache-control'),'no-store');
    }
  });
  for (const [label,bearer,status] of [['visitante',()=>null,401],['inválido',()=> 'invalid',401],['administrador',()=>adminToken,403]])
    it('cancelación autorización ' + label, async () => { const [doc] = await seedOrders(1); assert.equal((await cancel(doc._id.toHexString(),bearer())).status,status); assert.equal((await OrderModel.collection.findOne({_id:doc._id})).status,'PENDING'); });
  for (const change of [{active:false},{tokenVersion:1}]) it('cancelación rechaza cuenta revocada '+JSON.stringify(change), async () => {
    const [doc] = await seedOrders(1); await UserModel.updateOne({_id:user.id},{$set:change}); assert.equal((await cancel(doc._id.toHexString())).status,401);
  });
  it('cancelación rechaza token expirado', async () => { const [doc] = await seedOrders(1); mock.timers.enable({apis:['Date'],now:Date.now()+1900000}); assert.equal((await cancel(doc._id.toHexString())).status,401); });
  for (const timing of ['before','after']) it('revocación '+timing+' de escribir', async () => {
    const [doc] = await seedOrders(1), method = timing === 'before' ? 'findOne' : 'findOneAndUpdate', original = OrderModel[method]; let once = false;
    mock.method(OrderModel,method,function(...args){const query=original.apply(this,args),exec=query.exec; query.exec=async function(...params){const result=await exec.apply(this,params); if(!once){once=true;await UserModel.updateOne({_id:user.id},{$inc:{tokenVersion:1}});}return result;};return query;});
    assert.equal((await cancel(doc._id.toHexString())).status,401); assert.equal((await OrderModel.collection.findOne({_id:doc._id})).status,timing==='before'?'PENDING':'CANCELLED');
  });
  it('autoriza también cancelados, conflictos y pedidos inexistentes antes de responder', async () => {
    for (const status of ['CANCELLED','CONFIRMED','missing']) {
      await OrderModel.collection.deleteMany({}); await UserModel.updateOne({_id:user.id},{tokenVersion:0});
      const docs = status === 'missing' ? [] : await seedOrders(1,{status}); const original=OrderModel.findOne;
      mock.method(OrderModel,'findOne',function(...args){const query=original.apply(this,args),exec=query.exec;query.exec=async function(...params){const result=await exec.apply(this,params);await UserModel.updateOne({_id:user.id},{$inc:{tokenVersion:1}});return result;};return query;});
      const r=await cancel(docs[0]?._id.toHexString()??'a'.repeat(24));assert.equal(r.status,401);assert.equal(r.data.order,undefined);mock.restoreAll();
    }
  });
  it('total cero, históricos, filtros y recuperación del POST después de cancelar', async () => {
    await CouponModel.create(coupon({valueUnits:10000}));const b=await intent({couponCode:'NIBIRU10'}),created=await create(b),id=created.data.order.id;
    await ProductModel.updateOne({_id:product._id},{name:'Otro',priceCents:99999,active:false});await CategoryModel.updateOne({_id:category._id},{active:false});await CouponModel.updateOne({code:'NIBIRU10'},{active:false,valueUnits:1000,endDate:new Date('2020-01-01T00:00:00.000Z')});
    for(const model of [ProductModel,CategoryModel,CouponModel])for(const method of ['find','findOne','findById'])mock.method(model,method,()=>{throw Error('No consultar catálogo');});
    const r=await cancel(id);assert.equal(r.status,200);assert.equal(r.data.order.total,0);assert.deepEqual(r.data.order,{...created.data.order,status:'CANCELLED'});
    assert.equal((await get('/api/orders?status=PENDING')).data.orders.length,0);assert.deepEqual((await get('/api/orders?status=CANCELLED')).data.orders,[r.data.order]);assert.deepEqual((await get('/api/orders/'+id)).data.order,r.data.order);
    const replay=await create(b);assert.equal(replay.status,200);assert.deepEqual(replay.data.order,r.data.order);assert.equal(await OrderModel.countDocuments(),1);
  });
  it('solo cambia status, no elimina ni escribe en otras colecciones; DTO privado', async () => {
    const [doc]=await seedOrders(1);const snapshot=async()=>Promise.all([UserModel,ProductModel,CategoryModel,CouponModel].map(m=>m.collection.find({}).sort({_id:1}).toArray()));const before=await snapshot();
    for(const method of ['deleteOne','deleteMany','findOneAndDelete'])mock.method(OrderModel,method,()=>{throw Error('No eliminar');});
    const r=await cancel(doc._id.toHexString());assert.equal(r.status,200);assert.deepEqual(await OrderModel.collection.findOne({_id:doc._id}),{...doc,status:'CANCELLED'});assert.deepEqual(await snapshot(),before);
    for(const key of ['_id','__v','user','idempotencyKey','requestHash','tokenVersion','reference','valueUnits','priceCents'])assert.ok(!JSON.stringify(r.data).includes('"'+key+'"'));
  });
  it('datos históricos corruptos impiden escribir', async () => {
    const [doc]=await seedOrders(1,{totalCents:1});mock.method(OrderModel,'findOneAndUpdate',()=>{throw Error('No escribir');});assert.equal((await cancel(doc._id.toHexString())).status,500);assert.equal((await OrderModel.collection.findOne({_id:doc._id})).status,'PENDING');
  });
  for(const method of ['findOne','findOneAndUpdate'])for(const [kind,error,status] of [['interno',new Error('privado'),500],['red',new mongoose.mongo.MongoNetworkError('simulado'),503]])
    it('cancelación falla '+method+' '+kind,async()=>{const [doc]=await seedOrders(1);mock.method(OrderModel,method,()=>{throw error;});const r=await cancel(doc._id.toHexString());assert.equal(r.status,status);assert.ok(!r.data.msg.includes('privado'));});
  it('respuesta perdida después de escribir se recupera sin otra transición',async()=>{
    const [doc]=await seedOrders(1),original=OrderModel.findOneAndUpdate;mock.method(OrderModel,'findOneAndUpdate',function(...args){const q=original.apply(this,args),exec=q.exec;q.exec=async function(...params){await exec.apply(this,params);throw new mongoose.mongo.MongoNetworkError('Respuesta perdida simulada');};return q;});
    assert.equal((await cancel(doc._id.toHexString())).status,503);mock.restoreAll();const r=await cancel(doc._id.toHexString());assert.equal(r.status,200);assert.equal(r.data.order.status,'CANCELLED');assert.equal(await OrderModel.countDocuments(),1);
  });
  it('cancelación con desconexión real devuelve 503',async()=>{const [doc]=await seedOrders(1);await mongoose.disconnect();try{assert.equal((await cancel(doc._id.toHexString())).status,503);}finally{await mongoose.connect(uri);}});
});
