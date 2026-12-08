import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { Server } from '../dist/models/server.js';
import { CouponModel } from '../dist/models/coupon.model.js';
import { UserModel } from '../dist/models/user.model.js';
import { DiscountType } from '../dist/interfaces/coupon.interface.js';
import { normalizeCouponCode, minimumAmountToCents, moneyCentsToAmount, discountValueToUnits,
  discountUnitsToValue, isDiscountUnits, isValidCoupon, parseCanonicalDate, validCouponPeriod,
  couponStatus, calculateCouponDiscount } from '../dist/helpers/coupon.helper.js';
import { isValidPriceCents } from '../dist/models/product.model.js';
import { createCoupon, updateCoupon, deactivateCoupon } from '../dist/controllers/coupon.controller.js';

// Igual aislamiento que las cinco suites anteriores. Nunca leer .env ni abrir
// una conexión Mongoose antes de comprobar con MongoClient que la base es nueva.
const sourceUri = process.env.TEST_MONGODB_URI;
if (!sourceUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/pizzas_nibiru_register_test_[a-f0-9]+$/.test(sourceUri)) {
  throw new Error('TEST_MONGODB_URI debe apuntar a una base local nueva pizzas_nibiru_register_test_<hex>.');
}
const uri = sourceUri.replace('/pizzas_nibiru_register_test_', '/pizzas_nibiru_coupon_test_');
const databaseName = uri.slice(uri.lastIndexOf('/') + 1);
const secret = randomBytes(32), issuer = 'nibiru-coupon-test', audience = 'nibiru-coupon-api-test';
const password = '  Nibiru 🔭 demo ', root = '/api/admin/coupons';
const start = '2000-01-01T00:00:00.000Z', end = '2100-01-01T00:00:00.000Z';
const now = new Date('2027-01-15T00:00:00.000Z');
const payload = (changes = {}) => ({ code: 'NIBIRU10', description: 'Descuento de prueba',
  discountType: 'PERCENTAGE', value: 10, startDate: start, endDate: end, ...changes });
const stored = (changes = {}) => ({ code: 'NIBIRU10', description: 'Descuento de prueba',
  discountType: DiscountType.PERCENTAGE, valueUnits: 1000, startDate: new Date(start), endDate: new Date(end),
  minimumAmountCents: 0, active: true, ...changes });
let server, baseUrl, admin, client, adminToken, clientToken, originals;

async function send(path, { method = 'GET', token, body, raw, headers = {} } = {}) {
  const response = await fetch(baseUrl + path, { method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text();
  if (path.startsWith(root)) {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    for (const hidden of ['"_id"', '__v', 'valueUnits', 'minimumAmountCents', 'passwordHash', 'tokenVersion', 'private-coupon-error']) {
      assert.ok(!JSON.stringify(data).includes(hidden), 'No filtrar: ' + hidden);
    }
    if (response.status >= 400) { assert.deepEqual(Object.keys(data).sort(), ['msg', 'ok']); assert.equal(data.ok, false); }
  }
  return { status: response.status, data, response };
}

function assertDto(data, kind = 'one') {
  assert.deepEqual(Object.keys(data).sort(), (kind === 'list' ? ['ok', 'coupons', 'evaluatedAt'] :
    kind === 'write' ? ['ok', 'msg', 'coupon', 'evaluatedAt'] : ['ok', 'coupon', 'evaluatedAt']).sort());
  assert.equal(data.ok, true); assert.ok(parseCanonicalDate(data.evaluatedAt));
  for (const coupon of kind === 'list' ? data.coupons : [data.coupon]) {
    assert.deepEqual(Object.keys(coupon).sort(), ['id', 'code', 'description', 'discountType', 'value',
      'startDate', 'endDate', 'minimumAmount', 'active', 'status'].sort());
    assert.match(coupon.id, /^[a-f\d]{24}$/); assert.equal(coupon.code, normalizeCouponCode(coupon.code));
    assert.notEqual(discountValueToUnits(coupon.discountType, coupon.value), null);
    assert.notEqual(minimumAmountToCents(coupon.minimumAmount), null);
    assert.equal(coupon.status, couponStatus({ ...coupon, startDate: parseCanonicalDate(coupon.startDate),
      endDate: parseCanonicalDate(coupon.endDate) }, new Date(data.evaluatedAt)));
  }
}

function responseContext(locals = {}) {
  return { locals, statusCode: 200, headers: {}, body: null,
    setHeader(key, value) { this.headers[key] = value; },
    status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
}
function request(body, id) { return { body, query: {}, params: { id }, originalUrl: root }; }

// Intercalar cambios después de la lectura para probar conflictos sin esperas.
function afterRead(id, action) {
  const original = CouponModel.findById; let used = false;
  mock.method(CouponModel, 'findById', function(target, ...args) {
    const query = original.call(CouponModel, target, ...args);
    if (String(target) === id) {
      const lean = query.lean.bind(query);
      query.lean = async (...options) => {
        const result = await lean(...options);
        if (!used) { used = true; await action(); }
        return result;
      };
    }
    return query;
  });
}

describe('Cupones: reglas puras con hora explícita', () => {
  it('convierte códigos ASCII antes de mayúsculas y no admite equivalencias Unicode', () => {
    assert.equal(normalizeCouponCode(' nibiru10 '), 'NIBIRU10');
    for (const code of ['ß123', 'ı123', 'ＮＩＢＩＲＵ', 'NI BIRU', 'NI_BIRU', 'NI-BIRU', 'ab', 'A'.repeat(31), '', 123, null]) {
      assert.equal(normalizeCouponCode(code), null);
    }
    assert.equal(normalizeCouponCode('a'.repeat(30)), 'A'.repeat(30));
  });
  for (const [type, value, units] of [['PERCENTAGE', 10, 1000], ['PERCENTAGE', 12.5, 1250],
    ['PERCENTAGE', 0.01, 1], ['PERCENTAGE', 100, 10000], ['FIXED_AMOUNT', 50, 5000], ['FIXED_AMOUNT', 0.29, 29]]) {
    it(`conversión exacta ${type} ${value}`, () => {
      assert.equal(discountValueToUnits(type, value), units);
      assert.equal(discountUnitsToValue(type, units), value);
    });
  }
  for (const value of [0, -1, '10', null, undefined, true, NaN, Infinity, -Infinity, 0.001, 1.001, Number.MAX_VALUE, Number.MAX_SAFE_INTEGER]) {
    it('rechaza entrada monetaria ' + String(value), () => {
      assert.equal(discountValueToUnits('FIXED_AMOUNT', value), null);
      assert.equal(discountValueToUnits('PERCENTAGE', value), null);
      if (value !== 0) assert.equal(minimumAmountToCents(value), null);
    });
  }
  it('admite mínimo cero, limita porcentajes y no redondea entradas', () => {
    assert.equal(minimumAmountToCents(0), 0); assert.equal(moneyCentsToAmount(0), 0);
    assert.equal(minimumAmountToCents(200), 20000);
    assert.equal(discountValueToUnits('PERCENTAGE', 100.01), null);
    assert.equal(discountValueToUnits('OTRO', 10), null);
    assert.equal(isDiscountUnits('PERCENTAGE', 10001), false);
    assert.throws(() => discountUnitsToValue('PERCENTAGE', 10001));
    assert.throws(() => moneyCentsToAmount(-1));
  });
  for (const date of ['2027-02-30T00:00:00.000Z', '2027-02-29T00:00:00.000Z', '2027-01-01',
    '2027-01-01T00:00:00Z', '2027-01-01T00:00:00.000', '2027-01-01T00:00:00.000+00:00',
    '2027-13-01T00:00:00.000Z', '2027-01-01T24:00:00.000Z', 0, null]) {
    it('rechaza fecha no canónica ' + String(date), () => assert.equal(parseCanonicalDate(date), null));
  }
  it('admite año bisiesto y exige fin posterior', () => {
    assert.ok(parseCanonicalDate('2028-02-29T00:00:00.000Z'));
    assert.equal(validCouponPeriod(now, now), false);
    assert.equal(validCouponPeriod(new Date(end), new Date(start)), false);
  });
  for (const [at, expected] of [['2027-01-14T23:59:59.999Z', 'SCHEDULED'],
    ['2027-01-15T00:00:00.000Z', 'CURRENT'], ['2027-01-15T00:00:00.001Z', 'CURRENT'],
    ['2027-01-15T23:59:59.999Z', 'CURRENT'], ['2027-01-16T00:00:00.000Z', 'EXPIRED']]) {
    it('límite temporal ' + at, () => {
      const coupon = stored({ startDate: now, endDate: new Date('2027-01-16T00:00:00.000Z') });
      assert.equal(couponStatus(coupon, new Date(at)), expected);
      assert.equal(couponStatus({ ...coupon, active: false }, new Date(at)), 'INACTIVE');
      if (expected !== 'CURRENT') assert.deepEqual(calculateCouponDiscount(37800, coupon, new Date(at)), { applicable: false, reason: expected });
    });
  }
  it('calcula 10%, fijo, empate, fracción inferior y límite al subtotal', () => {
    assert.deepEqual(calculateCouponDiscount(37800, stored(), now), { applicable: true, discountCents: 3780, totalCents: 34020 });
    assert.deepEqual(calculateCouponDiscount(37800, stored({ discountType: DiscountType.FIXED_AMOUNT, valueUnits: 5000 }), now),
      { applicable: true, discountCents: 5000, totalCents: 32800 });
    assert.deepEqual(calculateCouponDiscount(1, stored({ valueUnits: 5000 }), now), { applicable: true, discountCents: 1, totalCents: 0 });
    assert.deepEqual(calculateCouponDiscount(1, stored(), now), { applicable: true, discountCents: 0, totalCents: 1 });
    assert.deepEqual(calculateCouponDiscount(10, stored({ discountType: DiscountType.FIXED_AMOUNT, valueUnits: 5000 }), now),
      { applicable: true, discountCents: 10, totalCents: 0 });
  });
  it('distingue mínimo no alcanzado, estado inactivo y 100% sin total negativo', () => {
    assert.deepEqual(calculateCouponDiscount(19999, stored({ minimumAmountCents: 20000 }), now), { applicable: false, reason: 'MINIMUM_AMOUNT' });
    assert.equal(calculateCouponDiscount(20000, stored({ minimumAmountCents: 20000 }), now).applicable, true);
    assert.deepEqual(calculateCouponDiscount(37800, stored({ valueUnits: 10000 }), now), { applicable: true, discountCents: 37800, totalCents: 0 });
    assert.deepEqual(calculateCouponDiscount(0, stored(), now), { applicable: true, discountCents: 0, totalCents: 0 });
    assert.deepEqual(calculateCouponDiscount(37800, stored({ active: false }), now), { applicable: false, reason: 'INACTIVE' });
  });
  it('rechaza subtotales, cupones y reloj inválidos', () => {
    for (const value of [-1, 1.1, NaN, Infinity, '100', Number.MAX_SAFE_INTEGER + 1]) {
      assert.deepEqual(calculateCouponDiscount(value, stored(), now), { applicable: false, reason: 'INVALID_SUBTOTAL' });
    }
    for (const change of [{ valueUnits: 10001 }, { code: null }, { active: 'true' }, { minimumAmountCents: -1 }]) {
      assert.equal(isValidCoupon(stored(change)), false);
      assert.deepEqual(calculateCouponDiscount(100, stored(change), now), { applicable: false, reason: 'INVALID_COUPON' });
    }
    assert.equal(calculateCouponDiscount(100, stored(), new Date(NaN)).reason, 'INVALID_COUPON');
    assert.throws(() => couponStatus(stored(), new Date(NaN)));
  });
  it('BigInt conserva precisión de multiplicación y rechaza resultados sin ida y vuelta', () => {
    const subtotal = 9007199254740990;
    assert.equal(isValidPriceCents(subtotal), true);
    assert.deepEqual(calculateCouponDiscount(subtotal, stored({ valueUnits: 10000 }), now),
      { applicable: true, discountCents: subtotal, totalCents: 0 });
    // El total matemático puede ser seguro como entero, pero no representable al enviarlo en MXN.
    const broken = calculateCouponDiscount(9007199254740988, stored({ discountType: DiscountType.FIXED_AMOUNT, valueUnits: 1 }), now);
    assert.equal(broken.applicable, false); assert.equal(broken.reason, 'UNREPRESENTABLE_RESULT');
    assert.equal(minimumAmountToCents(90071992547409.92), null);
    // El Number ya interpretado puede haber perdido dígitos: conservar la
    // limitación del contrato, sin afirmar que podemos recuperar el JSON original.
    assert.equal(minimumAmountToCents(Number.MAX_SAFE_INTEGER / 100), 9007199254740990);
  });
});

describe('Cupones administrativos en MongoDB real aislado', { concurrency: false }, () => {
  before(async () => {
    const inspection = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try {
      await inspection.connect();
      assert.equal((await inspection.db().listCollections().toArray()).length, 0, 'La base debe ser nueva.');
      assert.equal(mongoose.connection.readyState, 0);
    } finally { await inspection.close(); }
    process.env.JWT_SECRET = secret.toString('base64'); process.env.JWT_ISSUER = issuer;
    process.env.JWT_AUDIENCE = audience; process.env.JWT_TTL_SECONDS = '1800';
    process.env.MONGODB_URI = uri; process.env.PORT = '0'; process.env.CORS_ORIGIN = 'http://localhost:4200';
    server = await new Server().start(); baseUrl = `http://127.0.0.1:${server.address().port}`;
    assert.equal(await CouponModel.countDocuments(), 0, 'No crear cupones automáticamente.');
    for (const email of ['admin-coupon@example.com', 'cliente-coupon@example.com']) {
      const result = await send('/api/auth/register', { method: 'POST', body: { firstName: 'Ana', lastName: 'Pérez',
        email, phone: '+52 libre', password, confirmPassword: password } });
      assert.equal(result.status, 201);
    }
    // Fixture exclusiva de esta base: no existe promoción de administradores por HTTP.
    await UserModel.updateOne({ email: 'admin-coupon@example.com' }, { $set: { role: 'ADMIN_ROLE' }, $inc: { tokenVersion: 1 } });
    for (const [email, isAdmin] of [['admin-coupon@example.com', true], ['cliente-coupon@example.com', false]]) {
      const result = await send('/api/auth/login', { method: 'POST', body: { email, password } });
      assert.equal(result.status, 200);
      if (isAdmin) { admin = result.data.user; adminToken = result.data.token; }
      else { client = result.data.user; clientToken = result.data.token; }
    }
    originals = await UserModel.collection.find({}).toArray();
  });
  beforeEach(async () => {
    mock.restoreAll(); mock.timers.reset();
    assert.equal(mongoose.connection.name, databaseName, 'Nunca limpiar otra base.');
    await CouponModel.collection.deleteMany({});
    await UserModel.collection.deleteMany({}); await UserModel.collection.insertMany(originals.map(user => ({ ...user })));
  });
  after(async () => {
    mock.restoreAll(); mock.timers.reset();
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    // Conservar los datos ficticios; no borrar bases ni intervenir otros procesos.
  });

  it('modelo, colección, campos, índice único y defaults sin atributos derivados', async () => {
    assert.equal(CouponModel.collection.collectionName, 'coupons');
    assert.equal(CouponModel.schema.options.strict, 'throw');
    assert.equal(CouponModel.schema.path('code').options.immutable, true);
    assert.deepEqual(Object.keys(CouponModel.schema.paths).sort(),
      ['_id', '__v', 'code', 'description', 'discountType', 'valueUnits', 'startDate', 'endDate', 'minimumAmountCents', 'active'].sort());
    const indexes = await CouponModel.collection.indexes();
    assert.ok(indexes.some(index => index.key.code === 1 && index.unique === true && !index.partialFilterExpression));
    const result = await send(root, { method: 'POST', token: adminToken, body: payload({ code: ' nibiru10 ', description: ' Prueba ' }) });
    assert.equal(result.status, 201); assertDto(result.data, 'write');
    const raw = await CouponModel.collection.findOne({ code: 'NIBIRU10' });
    assert.equal(raw.valueUnits, 1000); assert.equal(raw.minimumAmountCents, 0); assert.equal(raw.active, true);
    assert.equal(raw.description, 'Prueba'); assert.ok(raw.startDate instanceof Date); assert.ok(raw.endDate instanceof Date);
    assert.equal(Object.hasOwn(raw, 'status'), false); assert.equal(Object.hasOwn(raw, 'evaluatedAt'), false);
  });
  it('guarda monto fijo y mínimo en centavos y entrega DTO en MXN', async () => {
    const result = await send(root, { method: 'POST', token: adminToken, body: payload({ discountType: 'FIXED_AMOUNT', value: 50, minimumAmount: 200 }) });
    assert.equal(result.status, 201); assertDto(result.data, 'write');
    assert.equal(result.data.coupon.value, 50); assert.equal(result.data.coupon.minimumAmount, 200);
    const raw = await CouponModel.collection.findOne({}); assert.equal(raw.valueUnits, 5000); assert.equal(raw.minimumAmountCents, 20000);
  });
  for (const field of ['code', 'description', 'discountType', 'value', 'startDate', 'endDate']) {
    it('exige campo HTTP ' + field, async () => {
      const body = payload(); delete body[field];
      assert.equal((await send(root, { method: 'POST', token: adminToken, body })).status, 400);
      assert.equal(await CouponModel.countDocuments(), 0);
    });
  }
  for (const [field, value] of [['code', 'ß123'], ['code', 'ı123'], ['code', 'ab'], ['code', 'A'.repeat(31)], ['code', 'NI BIRU'],
    ['code', 123], ['description', ' '], ['description', 'x'.repeat(501)], ['description', 123], ['discountType', 'percent'],
    ['value', 0], ['value', -1], ['value', '10'], ['value', null], ['value', 100.01], ['value', 0.001],
    ['value', Number.MAX_SAFE_INTEGER], ['minimumAmount', -1], ['minimumAmount', '0'], ['minimumAmount', 0.001],
    ['minimumAmount', null], ['active', 'false'], ['active', 0], ['active', null],
    ['startDate', '2027-02-30T00:00:00.000Z'], ['endDate', start], ['endDate', '1999-01-01T00:00:00.000Z']]) {
    it(`POST inválido ${field}=${String(value)}`, async () => {
      assert.equal((await send(root, { method: 'POST', token: adminToken, body: payload({ [field]: value }) })).status, 400);
      assert.equal(await CouponModel.countDocuments(), 0);
    });
  }
  for (const body of [null, [], 'texto', 123, true, {}]) {
    it('rechaza cuerpo incorrecto ' + JSON.stringify(body), async () => assert.equal(
      (await send(root, { method: 'POST', token: adminToken, body })).status, 400));
  }
  for (const field of ['id', '_id', '__v', 'status', 'evaluatedAt', 'valueUnits', 'minimumAmountCents', '$set', 'createdAt', 'uses']) {
    it('rechaza campo interno/desconocido ' + field, async () => {
      assert.equal((await send(root, { method: 'POST', token: adminToken, body: payload({ [field]: 1 }) })).status, 400);
      const coupon = await CouponModel.create(stored());
      assert.equal((await send(root + '/' + coupon.id, { method: 'PATCH', token: adminToken, body: { description: 'No guardar', [field]: 1 } })).status, 400);
      assert.equal((await CouponModel.findById(coupon.id)).description, coupon.description);
    });
  }
  it('el esquema protege importes internos, enum, código, fechas y strict', async () => {
    for (const change of [{ valueUnits: 10001 }, { valueUnits: 0 }, { valueUnits: '1000' }, { valueUnits: 1.1 },
      { valueUnits: Number.MAX_SAFE_INTEGER + 1 }, { discountType: 'OTRO' }, { minimumAmountCents: -1 },
      { minimumAmountCents: '0' }, { active: 'true' }, { endDate: new Date(start) }, { startDate: new Date(NaN) }, { code: 'ß123' }]) {
      await assert.rejects(new CouponModel(stored(change)).validate());
    }
    await assert.rejects(new CouponModel().validate());
    assert.throws(() => new CouponModel(stored({ status: 'CURRENT' })), mongoose.Error.StrictModeError);
    const coupon = await CouponModel.create(stored()); coupon.code = 'OTRO123';
    await assert.rejects(coupon.save(), mongoose.Error.ValidationError);
    assert.equal((await CouponModel.findById(coupon.id)).code, 'NIBIRU10');
  });
  it('resuelve códigos concurrentes por E11000 y conserva reserva inactiva', async () => {
    const results = await Promise.all([send(root, { method: 'POST', token: adminToken, body: payload() }),
      send(root, { method: 'POST', token: adminToken, body: payload({ code: ' nibiru10 ' }) })]);
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409]); assert.equal(await CouponModel.countDocuments(), 1);
    const coupon = await CouponModel.findOne({});
    assert.equal((await send(root + '/' + coupon.id, { method: 'DELETE', token: adminToken })).status, 200);
    assert.equal((await send(root, { method: 'POST', token: adminToken, body: payload() })).status, 409);
    await assert.rejects(CouponModel.create(stored()), error => error.code === 11000);
  });
  it('permite creación de los cuatro estados y reactivar vencido no cambia sus fechas', async () => {
    for (const [code, changes, status] of [['ACTIVO', {}, 'CURRENT'], ['FUTURO', { startDate: '2090-01-01T00:00:00.000Z' }, 'SCHEDULED'],
      ['VENCIDO', { endDate: '2001-01-01T00:00:00.000Z' }, 'EXPIRED'], ['INACTIVO', { active: false }, 'INACTIVE']]) {
      const result = await send(root, { method: 'POST', token: adminToken, body: payload({ code, ...changes }) });
      assert.equal(result.status, 201); assert.equal(result.data.coupon.status, status); assertDto(result.data, 'write');
    }
    const expired = await CouponModel.findOne({ code: 'VENCIDO' });
    await send(root + '/' + expired.id, { method: 'DELETE', token: adminToken });
    const result = await send(root + '/' + expired.id, { method: 'PATCH', token: adminToken, body: { active: true } });
    assert.equal(result.status, 200); assert.equal(result.data.coupon.status, 'EXPIRED');
    assert.equal(result.data.coupon.endDate, expired.endDate.toISOString());
    assert.equal((await CouponModel.findById(expired.id)).active, true);
  });
  it('listado ordenado, DTO exacto e individual incluidos inactivos', async () => {
    for (const code of ['ZZZ', 'AAA', 'MMM']) await CouponModel.create(stored({ code, active: code !== 'MMM' }));
    const result = await send(root, { token: adminToken }); assert.equal(result.status, 200); assertDto(result.data, 'list');
    assert.deepEqual(result.data.coupons.map(coupon => coupon.code), ['AAA', 'MMM', 'ZZZ']);
    for (const coupon of result.data.coupons) {
      const detail = await send(root + '/' + coupon.id.toUpperCase(), { token: adminToken });
      assert.equal(detail.status, 200); assertDto(detail.data); assert.equal(detail.data.coupon.id, coupon.id);
    }
  });
  it('filtros temporales usan un solo instante y respetan combinaciones incompatibles', async () => {
    const fixed = Date.now(); mock.timers.enable({ apis: ['Date'], now: fixed });
    const at = new Date(fixed);
    await CouponModel.create(stored({ code: 'INICIO', startDate: at }));
    await CouponModel.create(stored({ code: 'FIN', endDate: at }));
    await CouponModel.create(stored({ code: 'FUTURO', startDate: new Date(fixed + 1) }));
    await CouponModel.create(stored({ code: 'APAGADO', active: false, endDate: at }));
    for (const [status, code] of [['CURRENT', 'INICIO'], ['EXPIRED', 'FIN'], ['SCHEDULED', 'FUTURO'], ['INACTIVE', 'APAGADO']]) {
      const result = await send(root + '?status=' + status, { token: adminToken });
      assert.equal(result.status, 200); assertDto(result.data, 'list');
      assert.equal(result.data.evaluatedAt, at.toISOString()); assert.deepEqual(result.data.coupons.map(coupon => coupon.code), [code]);
    }
    for (const query of ['active=false&status=CURRENT', 'active=true&status=INACTIVE', 'discountType=FIXED_AMOUNT&status=CURRENT']) {
      assert.deepEqual((await send(root + '?' + query, { token: adminToken })).data.coupons, []);
    }
    mock.timers.reset();
  });
  it('busca literalmente código/descripción, combina AND y cuenta Unicode', async () => {
    const text = '.*+?^${}()|[]\\';
    const coupon = await CouponModel.create(stored({ description: 'Promoción ' + text + ' NUL\0', active: false }));
    await CouponModel.create(stored({ code: 'OTRO50', discountType: DiscountType.FIXED_AMOUNT, valueUnits: 5000 }));
    for (const q of ['bIrU', 'MOCIÓN', text, '\0']) {
      const result = await send(root + '?q=' + encodeURIComponent(q) + '&active=false&discountType=PERCENTAGE&status=INACTIVE', { token: adminToken });
      assert.equal(result.status, 200); assert.deepEqual(result.data.coupons.map(item => item.id), [coupon.id]);
    }
    assert.deepEqual((await send(root + '?q=ninguno', { token: adminToken })).data.coupons, []);
    assert.equal((await send(root + '?q=' + encodeURIComponent('🔭'.repeat(100)), { token: adminToken })).status, 200);
    assert.equal((await send(root + '?q=' + encodeURIComponent('🔭'.repeat(101)), { token: adminToken })).status, 400);
  });
  for (const query of ['foo=1', 'q=', 'q=%20', 'q=a&q=b', 'active=true&active=true', 'active=1', 'active=True',
    'active[]=true', 'active[x]=true', 'discountType=OTHER', 'status=current', 'status=CURRENT&status=EXPIRED', '$where=1']) {
    it('rechaza filtro ' + query, async () => assert.equal((await send(root + '?' + query, { token: adminToken })).status, 400));
  }
  it('PATCH parcial valida toda la combinación y conserva campos omitidos', async () => {
    const coupon = await CouponModel.create(stored());
    const first = await send(root + '/' + coupon.id, { method: 'PATCH', token: adminToken, body: { description: ' Nueva ', minimumAmount: 200 } });
    assert.equal(first.status, 200); assertDto(first.data, 'write'); assert.equal(first.data.coupon.value, 10);
    assert.equal(first.data.coupon.description, 'Nueva'); assert.equal(first.data.coupon.minimumAmount, 200);
    assert.equal((await send(root + '/' + coupon.id, { method: 'PATCH', token: adminToken, body: { discountType: 'FIXED_AMOUNT' } })).status, 400);
    const fixed = await send(root + '/' + coupon.id, { method: 'PATCH', token: adminToken, body: { discountType: 'FIXED_AMOUNT', value: 50 } });
    assert.equal(fixed.status, 200); assert.equal((await CouponModel.findById(coupon.id)).valueUnits, 5000);
    assert.equal((await send(root + '/' + coupon.id, { method: 'PATCH', token: adminToken, body: { value: 150 } })).status, 200);
    assert.equal((await send(root + '/' + coupon.id, { method: 'PATCH', token: adminToken, body: { discountType: 'PERCENTAGE', value: 150 } })).status, 400);
    assert.equal((await send(root + '/' + coupon.id, { method: 'PATCH', token: adminToken, body: { discountType: 'PERCENTAGE', value: 100 } })).status, 200);
    assert.equal((await send(root + '/' + coupon.id, { method: 'PATCH', token: adminToken, body: { discountType: 'PERCENTAGE' } })).status, 200);
  });
  it('PATCH de una fecha valida la otra y rechaza atómicamente campos inválidos', async () => {
    const coupon = await CouponModel.create(stored());
    const path = root + '/' + coupon.id;
    for (const body of [{ startDate: end }, { endDate: start }, { description: 'No guardar', value: 100.01 },
      { description: 'No guardar', endDate: '2027-02-30T00:00:00.000Z' }, { code: 'OTRO' }, {}]) {
      const previous = await CouponModel.collection.findOne({ _id: coupon._id });
      assert.equal((await send(path, { method: 'PATCH', token: adminToken, body })).status, 400);
      assert.deepEqual(await CouponModel.collection.findOne({ _id: coupon._id }), previous);
    }
    assert.equal((await send(path, { method: 'PATCH', token: adminToken, body: { startDate: '2001-01-01T00:00:00.000Z' } })).status, 200);
    assert.equal((await send(path, { method: 'PATCH', token: adminToken, body: { endDate: '2099-01-01T00:00:00.000Z' } })).status, 200);
  });
  it('DELETE idempotente y PATCH reactivan conservando ObjectId y todos los datos', async () => {
    const coupon = await CouponModel.create(stored()), path = root + '/' + coupon.id;
    for (let i = 0; i < 2; i++) {
      const result = await send(path, { method: 'DELETE', token: adminToken });
      assert.equal(result.status, 200); assertDto(result.data, 'write'); assert.equal(result.data.coupon.status, 'INACTIVE');
    }
    const result = await send(path, { method: 'PATCH', token: adminToken, body: { active: true } });
    assert.equal(result.status, 200); assert.equal(result.data.coupon.id, coupon.id);
    assert.equal(result.data.coupon.status, 'CURRENT'); assert.equal(await CouponModel.countDocuments(), 1);
    assert.deepEqual(await CouponModel.collection.findOne({ _id: coupon._id }), coupon.toObject());
  });
  for (const method of ['GET', 'PATCH', 'DELETE']) {
    it(method + ' valida ObjectId, ausencia, query y cuerpo DELETE', async () => {
      const options = { method, token: adminToken, ...(method === 'PATCH' ? { body: { active: false } } : {}) };
      for (const id of ['bad', 'abcdefghijkl', 'g'.repeat(24)]) assert.equal((await send(root + '/' + id, options)).status, 400);
      assert.equal((await send(root + '/' + new mongoose.Types.ObjectId(), options)).status, 404);
      const coupon = await CouponModel.create(stored());
      assert.equal((await send(root + '/' + coupon.id + '?active=true', options)).status, 400);
      if (method === 'DELETE') for (const body of [{}, null, false]) {
        assert.equal((await send(root + '/' + coupon.id, { ...options, body })).status, 400);
      }
    });
  }
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
    it(method + ' exige JWT y ADMIN_ROLE sin modificar documentos', async () => {
      const coupon = await CouponModel.create(stored());
      const path = method === 'GET' || method === 'POST' ? root : root + '/' + coupon.id;
      const body = method === 'POST' ? payload({ code: 'OTRO123' }) : method === 'PATCH' ? { active: false } : undefined;
      assert.equal((await send(path, { method, body })).status, 401);
      assert.equal((await send(path, { method, body, token: clientToken })).status, 403);
      assert.equal(await CouponModel.countDocuments(), 1); assert.equal((await CouponModel.findById(coupon.id)).active, true);
    });
  }
  for (const kind of ['inválido', 'firma ajena', 'expirado', 'revocado', 'inactivo', 'rol perdido', 'eliminado']) {
    it('rechaza JWT ' + kind + ' en todas las operaciones', async () => {
      const coupon = await CouponModel.create(stored()); let token = adminToken;
      const sign = (key = secret, expiresIn = 1800) => jwt.sign({ tokenVersion: 1 }, key,
        { algorithm: 'HS256', subject: admin.id, issuer, audience, expiresIn });
      if (kind === 'inválido') token = 'incorrecto';
      if (kind === 'firma ajena') token = sign(randomBytes(32));
      if (kind === 'expirado') token = sign(secret, -1);
      if (kind === 'revocado') await UserModel.updateOne({ _id: admin.id }, { $inc: { tokenVersion: 1 } });
      if (kind === 'inactivo') await UserModel.updateOne({ _id: admin.id }, { active: false });
      if (kind === 'rol perdido') await UserModel.updateOne({ _id: admin.id }, { role: 'CLIENT_ROLE' });
      if (kind === 'eliminado') await UserModel.deleteOne({ _id: admin.id });
      for (const [method, path, body] of [['GET', root], ['GET', root + '/' + coupon.id], ['POST', root, payload({ code: 'OTRO' })],
        ['PATCH', root + '/' + coupon.id, { active: false }], ['DELETE', root + '/' + coupon.id]]) {
        assert.equal((await send(path, { method, token, body })).status, kind === 'rol perdido' ? 403 : 401);
      }
      assert.equal((await CouponModel.findById(coupon.id)).active, true); assert.equal(await CouponModel.countDocuments(), 1);
    });
  }
  for (const [kind, action, expected] of [
    ['revocado', () => UserModel.updateOne({ _id: admin.id }, { $inc: { tokenVersion: 1 } }), 401],
    ['inactivo', () => UserModel.updateOne({ _id: admin.id }, { active: false }), 401],
    ['rol perdido', () => UserModel.updateOne({ _id: admin.id }, { role: 'CLIENT_ROLE' }), 403],
    ['eliminado', () => UserModel.deleteOne({ _id: admin.id }), 401],
  ]) for (const method of ['POST', 'PATCH', 'DELETE']) {
    it(`${method}: segunda comprobación detecta administrador ${kind}`, async () => {
      const coupon = await CouponModel.create(stored()), original = UserModel.findById; let used = false;
      mock.method(UserModel, 'findById', function(id, ...args) {
        const query = original.call(UserModel, id, ...args), lean = query.lean.bind(query);
        query.lean = async (...options) => {
          if (String(id) === admin.id && !used) { used = true; await action(); }
          return lean(...options);
        }; return query;
      });
      const response = responseContext({ authUser: admin, authTokenVersion: 1 });
      const controller = method === 'POST' ? createCoupon : method === 'PATCH' ? updateCoupon : deactivateCoupon;
      await controller(request(method === 'POST' ? payload({ code: 'OTRO' }) : method === 'PATCH' ? { active: false } : undefined, coupon.id), response);
      assert.equal(used, true); assert.equal(response.statusCode, expected);
      assert.equal(await CouponModel.countDocuments(), 1); assert.equal((await CouponModel.findById(coupon.id)).active, true);
    });
  }
  it('revocación entre middleware y controlador HTTP impide crear', async () => {
    const original = UserModel.findById; let reads = 0;
    mock.method(UserModel, 'findById', function(id, ...args) {
      const query = original.call(UserModel, id, ...args), lean = query.lean.bind(query);
      query.lean = async (...options) => {
        const result = await lean(...options);
        if (String(id) === admin.id && ++reads === 1) await UserModel.updateOne({ _id: admin.id }, { $inc: { tokenVersion: 1 } });
        return result;
      }; return query;
    });
    assert.equal((await send(root, { method: 'POST', token: adminToken, body: payload() })).status, 401);
    assert.equal(await CouponModel.countDocuments(), 0);
  });
  it('rechaza contexto de escritura ausente o versión inválida', async () => {
    for (const locals of [{}, { authUser: admin }, { authUser: admin, authTokenVersion: -1 }]) {
      const response = responseContext(locals); await createCoupon(request(payload()), response); assert.equal(response.statusCode, 401);
    }
    assert.equal(await CouponModel.countDocuments(), 0);
  });
  for (const method of ['PATCH', 'DELETE']) for (const field of ['description', 'valueUnits', 'startDate', 'endDate', 'minimumAmountCents', 'active']) {
    it(`${method} detecta conflicto concurrente en ${field} sin reintentar`, async () => {
      const coupon = await CouponModel.create(stored());
      const change = { description: 'Edición concurrente', valueUnits: 2000, startDate: new Date('2001-01-01T00:00:00.000Z'),
        endDate: new Date('2099-01-01T00:00:00.000Z'), minimumAmountCents: 1, active: false };
      afterRead(coupon.id, () => CouponModel.collection.updateOne({ _id: coupon._id }, { $set: { [field]: change[field] } }));
      const result = await send(root + '/' + coupon.id, { method, token: adminToken, ...(method === 'PATCH' ? { body: { description: 'No sobrescribir' } } : {}) });
      assert.equal(result.status, method === 'DELETE' && field === 'active' ? 200 : 409);
      const actual = await CouponModel.findById(coupon.id);
      assert.equal(actual.description, field === 'description' ? change.description : coupon.description);
      assert.equal(actual.active, field === 'active' ? false : true);
    });
  }
  for (const method of ['PATCH', 'DELETE']) it(method + ' concurrente desaparecido devuelve 404 sin recrear', async () => {
    const coupon = await CouponModel.create(stored()); afterRead(coupon.id, () => CouponModel.deleteOne({ _id: coupon._id }));
    const result = await send(root + '/' + coupon.id, { method, token: adminToken, ...(method === 'PATCH' ? { body: { value: 20 } } : {}) });
    assert.equal(result.status, 404); assert.equal(await CouponModel.countDocuments(), 0);
  });
  it('dos desactivaciones HTTP concurrentes son idempotentes', async () => {
    const coupon = await CouponModel.create(stored());
    const results = await Promise.all([1, 2].map(() => send(root + '/' + coupon.id, { method: 'DELETE', token: adminToken })));
    assert.deepEqual(results.map(result => result.status), [200, 200]); assert.equal(await CouponModel.countDocuments(), 1);
  });
  it('una desactivación concurrente con edición incompatible no se acepta como idempotente', async () => {
    const coupon = await CouponModel.create(stored());
    afterRead(coupon.id, () => CouponModel.collection.updateOne({ _id: coupon._id }, { $set: { active: false, description: 'Concurrente' } }));
    assert.equal((await send(root + '/' + coupon.id, { method: 'DELETE', token: adminToken })).status, 409);
    assert.equal((await CouponModel.findById(coupon.id)).description, 'Concurrente');
  });
  for (const [label, errorFactory, status] of [
    ['validación', () => new mongoose.Error.ValidationError(), 400],
    ['red simulada', () => new mongoose.mongo.MongoNetworkError('private-coupon-error'), 503],
    ['selección simulada', () => new mongoose.mongo.MongoServerSelectionError('private-coupon-error', {}), 503],
    ['inesperado simulado', () => new Error('private-coupon-error'), 500],
  ]) it('clasifica ' + label + ' sin filtrar detalles', async () => {
    const coupon = await CouponModel.create(stored());
    for (const [modelMethod, path, options] of [['find', root, {}], ['findOne', root + '/' + coupon.id, {}],
      ['save', root, { method: 'POST', body: payload({ code: 'OTRO' }) }],
      ['findOneAndUpdate', root + '/' + coupon.id, { method: 'PATCH', body: { value: 20 } }]]) {
      const target = modelMethod === 'save' ? CouponModel.prototype : CouponModel;
      const stub = mock.method(target, modelMethod, () => { throw errorFactory(); });
      const result = await send(path, { token: adminToken, ...options }); assert.equal(result.status, status); stub.mock.restore();
      assert.equal(await CouponModel.countDocuments(), 1); assert.equal((await CouponModel.findById(coupon.id)).valueUnits, 1000);
    }
  });
  it('no expone documentos corruptos que no permiten construir el DTO', async () => {
    const coupon = await CouponModel.create(stored()); await CouponModel.collection.updateOne({ _id: coupon._id }, { $set: { valueUnits: 10001 } });
    assert.equal((await send(root, { token: adminToken })).status, 500);
    assert.equal((await send(root + '/' + coupon.id, { token: adminToken })).status, 500);
  });
  it('espera CouponModel.init antes de escuchar y rechaza fallos de índice', async () => {
    let release, entered;
    const blocked = new Promise(resolve => { release = resolve; }), ready = new Promise(resolve => { entered = resolve; });
    const original = CouponModel.init.bind(CouponModel);
    const stub = mock.method(CouponModel, 'init', async () => { entered(); await blocked; return original(); });
    let listening = false;
    const starting = new Server().start().then(value => { listening = true; return value; });
    await ready; assert.equal(listening, false); release();
    const extra = await starting; await new Promise(resolve => extra.close(resolve)); stub.mock.restore();
    const fail = mock.method(CouponModel, 'init', async () => { throw new Error('private-coupon-error'); });
    await assert.rejects(new Server().start(), { message: 'No se pudo inicializar el modelo de cupones y su índice de código.' }); fail.mock.restore();
  });
  it('conserva no-store antes del parser, CORS y las rutas existentes', async () => {
    assert.equal((await send(root, { method: 'POST', token: adminToken, raw: '{' })).status, 400);
    assert.equal((await send(root, { method: 'POST', token: adminToken, body: payload({ description: 'x'.repeat(110000) }) })).status, 413);
    assert.equal((await send(root + '?active=true', { method: 'POST', token: adminToken, body: payload() })).status, 400);
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      const response = await fetch(baseUrl + root, { method: 'OPTIONS', headers: { Origin: 'http://localhost:4200',
        'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'authorization,content-type' } });
      assert.equal(response.status, 204); assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:4200');
      assert.ok(response.headers.get('access-control-allow-methods').split(',').includes(method));
      assert.match(response.headers.get('access-control-allow-headers'), /authorization/i);
    }
    for (const path of ['/api/health', '/api/categories', '/api/products', '/api/admin/categories', '/api/admin/products', '/api/admin/users', '/api/auth/me']) {
      assert.equal((await send(path, { token: adminToken })).status, 200);
    }
    assert.equal((await fetch(baseUrl + '/api/coupons')).status, 404);
    assert.equal((await fetch(baseUrl + '/api/coupons/validate', { method: 'POST' })).status, 404);
  });
  it('desconexión real produce 503 y permite recuperarse sin perder documentos', async () => {
    const coupon = await CouponModel.create(stored()); await mongoose.disconnect();
    try {
      assert.equal((await send(root, { token: adminToken })).status, 503);
      for (const controller of [createCoupon, updateCoupon, deactivateCoupon]) {
        const response = responseContext({ authUser: admin, authTokenVersion: 1 });
        await controller(request(controller === createCoupon ? payload() : controller === updateCoupon ? { active: false } : undefined, coupon.id), response);
        assert.equal(response.statusCode, 503);
      }
    } finally { await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 }); }
    assert.equal(await CouponModel.countDocuments(), 1); assert.equal((await send(root + '/' + coupon.id, { token: adminToken })).status, 200);
  });
});
