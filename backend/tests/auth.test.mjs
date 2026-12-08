import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import * as argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { ipKeyGenerator } from 'express-rate-limit';
import { Server } from '../dist/models/server.js';
import { UserModel } from '../dist/models/user.model.js';
import { initializeJwt, generateJWT, verifyJWT } from '../dist/helpers/jwt.helper.js';
import { loginIpLimit, loginAccountLimit, credentialsIpLimit, credentialsAccountLimit, credentialsPasswordLimit } from '../dist/middlewares/login-rate-limit.middleware.js';

const sourceUri = process.env.TEST_MONGODB_URI;
if (!sourceUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/pizzas_nibiru_register_test_[a-f0-9]+$/.test(sourceUri)) {
  throw new Error('TEST_MONGODB_URI debe apuntar a una base local nueva pizzas_nibiru_register_test_<hex>.');
}
// Otra base para esta suite, incluso si node --test ejecuta ambos archivos a la vez.
const uri = sourceUri.replace('/pizzas_nibiru_register_test_', '/pizzas_nibiru_auth_test_');
const secret = randomBytes(32);
const issuer = 'nibiru-auth-test';
const audience = 'nibiru-api-test';
const password = '  Nibiru 🔭 demo ';
const email = 'cliente@example.com';
const attempts = new Set([email]);
const ips = ['127.0.0.1', '::ffff:127.0.0.1', '::1'];
let httpServer, baseUrl, userId, reusableHash;

function config() {
  process.env.JWT_SECRET = secret.toString('base64');
  process.env.JWT_ISSUER = issuer;
  process.env.JWT_AUDIENCE = audience;
  process.env.JWT_TTL_SECONDS = '1800';
}
async function requestLogin(body = { email, password }, options = {}) {
  if (typeof body?.email === 'string') attempts.add(body.email.trim().toLowerCase());
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...options,
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json();
  assert.ok(!JSON.stringify(data).includes('$argon2') && !JSON.stringify(data).includes(password));
  return { response, data, status: response.status };
}
async function me(token, header) {
  const response = await fetch(`${baseUrl}/api/auth/me`, {
    headers: header === undefined ? (token ? { Authorization: `Bearer ${token}` } : {}) : { Authorization: header },
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return { status: response.status, data: await response.json() };
}
function signed(changes = {}, options = {}, key = secret) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({ sub: userId, tokenVersion: 0, iss: issuer, aud: audience, iat: now, exp: now + 1800, ...changes }, key, {
    algorithm: 'HS256', ...options,
  });
}
async function resetLimits() {
  const ids = (await UserModel.find().select('_id').lean()).map(user => user._id.toString());
  for (const id of ids) await credentialsAccountLimit.resetKey(id);
  for (const ip of ips) {
    const key = ipKeyGenerator(ip);
    await loginIpLimit.resetKey(key);
    await credentialsIpLimit.resetKey(key);
    for (const id of ids) await credentialsPasswordLimit.resetKey(`${key}:${id}`);
    for (const account of attempts) {
      await loginAccountLimit.resetKey(`${key}:${createHash('sha256').update(account).digest('hex')}`);
    }
  }
}

describe('Login, JWT y /me en MongoDB aislado', { concurrency: false }, () => {
  before(async () => {
    config();
    // Inspeccionar sin inicializar modelos ni crear colecciones de Mongoose.
    const inspection = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try {
      await inspection.connect();
      assert.equal((await inspection.db().listCollections().toArray()).length, 0, 'La base debe ser nueva.');
    } finally { await inspection.close(); }
    const probe = createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    process.env.PORT = String(probe.address().port);
    await new Promise(resolve => probe.close(resolve));
    process.env.MONGODB_URI = uri;
    process.env.CORS_ORIGIN = 'http://localhost:4200';
    httpServer = await new Server().start();
    baseUrl = `http://127.0.0.1:${process.env.PORT}`;
    const register = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'Ana', lastName: 'Pérez', email, phone: '123', password, confirmPassword: password }),
    });
    assert.equal(register.status, 201);
    const user = await UserModel.findOne({ email }).select('+passwordHash');
    userId = user.id;
    reusableHash = user.passwordHash;
  });

  beforeEach(async () => {
    config(); initializeJwt();
    await UserModel.updateOne({ _id: userId }, { $set: { active: true, role: 'CLIENT_ROLE', firstName: 'Ana', email, passwordHash: reusableHash, tokenVersion: 0 } });
    await resetLimits();
  });

  after(async () => {
    mock.restoreAll();
    if (httpServer) await new Promise(resolve => httpServer.close(resolve));
    await mongoose.disconnect();
  });

  it('inicia sesión, normaliza email y emite únicamente claims mínimos con firma HS256', async () => {
    const result = await requestLogin({ email: ' CLIENTE@EXAMPLE.COM ', password });
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.data).sort(), ['expiresIn', 'ok', 'token', 'user']);
    assert.equal(result.data.expiresIn, 1800);
    assert.equal(Object.hasOwn(result.data, 'tokenType'), false);
    assert.deepEqual(Object.keys(result.data.user).sort(), ['email', 'firstName', 'id', 'lastName', 'phone', 'role']);
    assert.equal(result.data.user.id, userId);
    const payload = jwt.verify(result.data.token, secret, { algorithms: ['HS256'], issuer, audience });
    assert.deepEqual(Object.keys(payload).sort(), ['aud', 'exp', 'iat', 'iss', 'sub', 'tokenVersion']);
    assert.equal(payload.sub, userId);
    assert.equal(payload.exp - payload.iat, 1800);
    const profile = await me(result.data.token);
    assert.equal(profile.status, 200);
    assert.deepEqual(profile.data, { ok: true, user: result.data.user });
  });

  it('usa la misma respuesta para contraseña incorrecta, cuenta inexistente e inactiva', async () => {
    const wrong = await requestLogin({ email, password: password.trim() });
    const missing = await requestLogin({ email: 'nadie@example.com', password });
    await UserModel.updateOne({ _id: userId }, { active: false });
    const inactive = await requestLogin();
    for (const result of [wrong, missing, inactive]) {
      assert.equal(result.status, 401);
      assert.deepEqual(result.data, { ok: false, msg: 'Correo o contraseña incorrectos.' });
    }
  });

  it('rechaza objetos, tipos, campos adicionales y contraseñas vacías o mayores de 128 puntos', async () => {
    for (const body of [null, [], {}, { email }, { password }, { email, password, role: 'ADMIN_ROLE' },
      { email: { $ne: null }, password }, { email, password: 23 }, { email: 'incorrecto', password },
      { email, password: '' }, { email, password: '🔭'.repeat(129) }]) {
      assert.equal((await requestLogin(body)).status, 400);
    }
    const malformed = await requestLogin({}, { body: '{"email":' });
    assert.equal(malformed.status, 400);
  });

  it('admite contraseñas de políticas anteriores sin trim ni truncamiento', async () => {
    for (const legacy of ['x', '🔭'.repeat(128)]) {
      const account = `legacy-${randomUUID()}@example.com`;
      await UserModel.create({ firstName: 'Demo', lastName: 'Anterior', email: account, phone: '1',
        passwordHash: await argon2.hash(legacy, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }) });
      assert.equal((await requestLogin({ email: account, password: legacy })).status, 200);
    }
  });

  it('consulta el rol y los datos actuales y rechaza la desactivación posterior', async () => {
    const token = (await requestLogin()).data.token;
    await UserModel.updateOne({ _id: userId }, { role: 'ADMIN_ROLE', firstName: 'Actualizado' });
    const profile = await me(token);
    assert.equal(profile.status, 200);
    assert.equal(profile.data.user.role, 'ADMIN_ROLE');
    assert.equal(profile.data.user.firstName, 'Actualizado');
    await UserModel.updateOne({ _id: userId }, { active: false });
    assert.equal((await me(token)).status, 401);
  });

  it('rechaza tokens de usuarios eliminados', async () => {
    const user = await UserModel.create({ firstName: 'Demo', lastName: 'Temporal', email: `${randomUUID()}@example.com`, phone: '1', passwordHash: reusableHash });
    const token = generateJWT(user.id, 0);
    await UserModel.deleteOne({ _id: user.id });
    assert.equal((await me(token)).status, 401);
  });

  it('rechaza Authorization ausente, esquemas incorrectos y más de un token', async () => {
    assert.equal((await me()).status, 401);
    for (const header of ['Basic demo', 'Bearer', 'Bearer a b', 'Bearer a,Bearer b', 'Bearer a\tb']) {
      assert.equal((await me(null, header)).status, 401);
    }
  });

  it('rechaza tokens modificados, mal formados o firmados con otra clave', async () => {
    const token = signed();
    const parts = token.split('.');
    parts[1] = Buffer.from(JSON.stringify({ sub: new mongoose.Types.ObjectId().toString() })).toString('base64url');
    for (const invalid of ['abc', 'a.b.c', parts.join('.'), signed({}, {}, randomBytes(32))]) {
      assert.equal((await me(invalid)).status, 401);
    }
  });

  it('rechaza emisor, destinatario y algoritmo incorrectos', async () => {
    for (const token of [signed({ iss: 'otro' }), signed({ aud: 'otro' }), signed({}, { algorithm: 'HS384' }),
      jwt.sign({ sub: userId }, '', { algorithm: 'none' })]) {
      assert.equal((await me(token)).status, 401);
    }
  });

  it('rechaza claims ausentes, tipos incorrectos y fechas incoherentes', async () => {
    const now = Math.floor(Date.now() / 1000);
    const base = { sub: userId, tokenVersion: 0, iss: issuer, aud: audience, iat: now, exp: now + 1800 };
    for (const name of ['sub', 'iat', 'exp']) {
      const claims = { ...base }; delete claims[name];
      const options = name === 'iat' ? { algorithm: 'HS256', noTimestamp: true } : { algorithm: 'HS256' };
      assert.equal((await me(jwt.sign(claims, secret, options))).status, 401);
    }
    for (const claims of [{ sub: 'not-an-id' }, { sub: 42 }, { iat: now + 100, exp: now + 1900 },
      { iat: now - 2000, exp: now - 200 }, { exp: now + 10 }, { exp: now + 1801 }, { role: 'ADMIN_ROLE' }]) {
      assert.equal((await me(jwt.sign({ ...base, ...claims }, secret, { algorithm: 'HS256' }))).status, 401);
    }
    // Construir JWT firmados con tipos que jwt.sign normalmente rechaza.
    for (const invalid of [{ iat: String(now) }, { exp: String(now + 1800) }, { sub: [] }, { iat: now + 0.5 }, { aud: [audience] }]) {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const body = Buffer.from(JSON.stringify({ ...base, ...invalid })).toString('base64url');
      const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
      assert.equal((await me(`${header}.${body}.${signature}`)).status, 401);
    }
  });

  it('comprueba expiración efectiva y expiresIn configurado sin esperar 30 minutos', async () => {
    process.env.JWT_TTL_SECONDS = '2'; initializeJwt();
    const result = await requestLogin();
    assert.equal(result.data.expiresIn, 2);
    assert.equal((await me(result.data.token)).status, 200);
    await new Promise(resolve => setTimeout(resolve, 2100));
    assert.equal((await me(result.data.token)).status, 401);
  });

  it('rechaza configuración ausente, Base64 inválido, claves cortas y TTL incorrectos', () => {
    const invalid = [
      { JWT_SECRET: undefined }, { JWT_SECRET: 'no-base64!' }, { JWT_SECRET: randomBytes(16).toString('base64') },
      { JWT_ISSUER: '' }, { JWT_AUDIENCE: '' }, { JWT_TTL_SECONDS: undefined },
      ...['0', '-1', '1.5', 'abc', '1801'].map(value => ({ JWT_TTL_SECONDS: value })),
    ];
    for (const overrides of invalid) {
      config();
      for (const [name, value] of Object.entries(overrides)) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      assert.throws(() => new Server(), /JWT/);
    }
    config(); initializeJwt();
  });

  it('termina con código 1 si falta JWT_SECRET antes de conectar o escuchar', () => {
    const environment = { ...process.env }; delete environment.JWT_SECRET;
    const child = spawnSync(process.execPath, ['dist/app.js'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env: environment, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(child.status, 1);
    assert.ok(child.stderr.includes('JWT_SECRET'));
    assert.ok(!child.stdout.includes('Escuchando'));
  });

  it('limita a cinco credenciales incorrectas por cuenta/IP normalizada', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal((await requestLogin({ email: attempt % 2 ? ' CLIENTE@EXAMPLE.COM ' : email, password: 'incorrecta' })).status, 401);
    }
    const blocked = await requestLogin();
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.response.headers.get('retry-after')) > 0);
    assert.deepEqual(blocked.data, { ok: false, msg: 'Demasiados intentos. Inténtalo más tarde.' });
    assert.equal((await requestLogin({ email: 'otra@example.com', password })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/health`)).status, 200);
    assert.equal((await me(generateJWT(userId, 0))).status, 200);
    const account = `register-${randomUUID()}@example.com`;
    assert.equal((await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'Demo', lastName: 'Cliente', email: account, phone: '1', password, confirmPassword: password }),
    })).status, 201);
  });

  it('aplica el mismo límite a cuentas inexistentes', async () => {
    const absent = 'absent-limit@example.com';
    for (let attempt = 0; attempt < 5; attempt++) assert.equal((await requestLogin({ email: absent, password })).status, 401);
    assert.equal((await requestLogin({ email: absent, password })).status, 429);
  });

  it('descuenta éxitos, entrada inválida y errores internos del contador de credenciales', async () => {
    for (let attempt = 0; attempt < 6; attempt++) assert.equal((await requestLogin()).status, 200);
    for (let attempt = 0; attempt < 6; attempt++) assert.equal((await requestLogin({ email, password: '' })).status, 400);
    const find = mock.method(UserModel, 'findOne', () => ({ select() { throw new Error('private-error'); } }));
    try {
      for (let attempt = 0; attempt < 6; attempt++) assert.equal((await requestLogin()).status, 500);
    } finally { find.mock.restore(); }
    assert.equal((await requestLogin()).status, 200);
  });

  it('limita a treinta solicitudes por IP sin confiar en X-Forwarded-For', async () => {
    for (let attempt = 0; attempt < 30; attempt++) {
      assert.equal((await requestLogin({}, { headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `192.0.2.${attempt + 1}` } })).status, 400);
    }
    const blocked = await requestLogin();
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.response.headers.get('retry-after')) > 0);
  });

  it('descuenta reservas concurrentes que terminan en éxito', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => requestLogin()));
    assert.ok(results.some(result => result.status === 200));
    assert.ok(results.every(result => [200, 429].includes(result.status)));
    assert.equal((await requestLogin()).status, 200);
  });

  it('normaliza direcciones IPv6 mediante la biblioteca', async () => {
    assert.equal(ipKeyGenerator('2001:db8:abcd:1200::1'), ipKeyGenerator('2001:db8:abcd:1200::2'));
    const ipv6Url = baseUrl.replace('127.0.0.1', '[::1]');
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal((await fetch(`${ipv6Url}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'incorrecta' }),
      })).status, 401);
    }
    assert.equal((await fetch(`${ipv6Url}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    })).status, 429);
  });

  it('responde 503 sin confundir una desconexión real con credenciales inválidas', async () => {
    const token = generateJWT(userId, 0);
    await mongoose.disconnect();
    try {
      for (let attempt = 0; attempt < 6; attempt++) assert.equal((await requestLogin()).status, 503);
      assert.equal((await me(token)).status, 503);
      assert.equal((await fetch(`${baseUrl}/api/health`)).status, 503);
    } finally { await mongoose.connect(uri); }
    assert.equal((await requestLogin()).status, 200);
  });

  async function patchMe(body, token = generateJWT(userId, 0), options = {}) {
    const response = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...options,
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = await response.json();
    const serialized = JSON.stringify(data);
    for (const sensitive of [password, reusableHash, secret.toString('base64'), token, 'private-patch-error']) {
      if (sensitive) assert.ok(!serialized.includes(sensitive), 'No debe filtrar información sensible.');
    }
    if (response.status === 200) {
      assert.deepEqual(Object.keys(data).sort(), ['ok', 'user']);
      assert.equal(data.ok, true);
      assert.deepEqual(Object.keys(data.user).sort(), ['email', 'firstName', 'id', 'lastName', 'phone', 'role']);
    } else {
      assert.deepEqual(Object.keys(data).sort(), ['msg', 'ok']);
      assert.equal(data.ok, false);
      assert.equal(typeof data.msg, 'string');
    }
    return { status: response.status, data, response };
  }
  const stored = id => UserModel.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });

  for (const role of ['CLIENT_ROLE', 'ADMIN_ROLE']) {
    it('PATCH actualiza los tres datos propios y conserva los campos internos para ' + role, async () => {
      await UserModel.updateOne({ _id: userId }, { $set: { role } });
      const before = await stored(userId), count = await UserModel.countDocuments();
      const token = (await requestLogin()).data.token;
      const claims = jwt.decode(token);
      const changes = { firstName: '  Carlos 🔭  ', lastName: ' García López ', phone: ' +52 teléfono libre ' };
      const result = await patchMe(changes, token);
      assert.equal(result.status, 200);
      const after = await stored(userId);
      assert.deepEqual(after, { ...before, firstName: 'Carlos 🔭', lastName: 'García López', phone: '+52 teléfono libre' });
      assert.equal(await UserModel.countDocuments(), count);
      assert.deepEqual(result.data.user, { id: userId, firstName: after.firstName, lastName: after.lastName,
        phone: after.phone, email: before.email, role });
      const profile = await me(token);
      assert.equal(profile.status, 200);
      assert.deepEqual(profile.data, result.data);
      assert.deepEqual(jwt.decode(token), claims);
    });
  }

  for (const changes of [{ firstName: 'Nombre parcial' }, { lastName: 'Apellido parcial' },
    { phone: 'Teléfono sin formato obligatorio' }, { firstName: 'Dos', phone: 'Campos' }]) {
    it('PATCH admite actualización parcial ' + Object.keys(changes).join(', '), async () => {
      const before = await stored(userId);
      assert.equal((await patchMe(changes)).status, 200);
      assert.deepEqual(await stored(userId), { ...before, ...changes });
    });
  }

  it('PATCH responde 200 cuando los valores ya son los existentes', async () => {
    const before = await stored(userId);
    assert.equal((await patchMe({ firstName: before.firstName, lastName: before.lastName, phone: before.phone })).status, 200);
    assert.deepEqual(await stored(userId), before);
  });

  for (const [name, body] of [
    ['ausente', undefined], ['vacío', {}], ['null', null], ['arreglo', []], ['cadena', 'dato'], ['número raíz', 42],
    ...['firstName', 'lastName', 'phone'].flatMap(field =>
      [null, 42, false, {}, [], '', ' \t\n '].map(value => [field + ' inválido ' + JSON.stringify(value), { [field]: value }])),
  ]) {
    it('PATCH rechaza cuerpo o valor ' + name + ' sin persistir cambios', async () => {
      const before = await stored(userId), count = await UserModel.countDocuments();
      assert.equal((await patchMe(body)).status, 400);
      assert.deepEqual(await stored(userId), before);
      assert.equal(await UserModel.countDocuments(), count);
    });
  }

  for (const field of ['id', '_id', 'email', 'password', 'passwordHash', 'confirmPassword', 'role', 'active',
    'createdAt', '__v', 'tokenVersion', 'unknown', '$set', '$unset', 'firstName.value', 'firstName ', '__proto__', 'constructor']) {
    it('PATCH rechaza campo prohibido ' + field + ' incluso mezclado con campos válidos', async () => {
      const before = await stored(userId);
      const body = { firstName: 'No debe guardarse', [field]: field === 'active' ? false : 'valor prohibido' };
      assert.equal((await patchMe(body)).status, 400);
      assert.deepEqual(await stored(userId), before);
    });
  }

  it('PATCH rechaza JSON mal formado y cuerpos demasiado grandes con no-store', async () => {
    const before = await stored(userId);
    assert.equal((await patchMe({}, undefined, { body: '{"firstName":' })).status, 400);
    assert.equal((await patchMe({ firstName: 'a'.repeat(110 * 1024) })).status, 413);
    assert.deepEqual(await stored(userId), before);
  });

  it('PATCH rechaza JWT ausente, inválido, modificado o expirado', async () => {
    const before = await stored(userId);
    const now = Math.floor(Date.now() / 1000);
    const parts = signed().split('.');
    parts[1] = Buffer.from(JSON.stringify({ sub: new mongoose.Types.ObjectId().toString() })).toString('base64url');
    for (const token of [null, 'a.b.c', signed({}, {}, randomBytes(32)),
      parts.join('.'), signed({ iat: now - 1801, exp: now - 1 })]) {
      const result = await patchMe({ firstName: 'No autorizado' }, token);
      assert.equal(result.status, 401);
      assert.equal(result.response.headers.get('www-authenticate'), 'Bearer');
    }
    assert.deepEqual(await stored(userId), before);
  });

  it('PATCH no permite seleccionar otra cuenta por body, query ni params', async () => {
    const other = await UserModel.create({ firstName: 'Otra', lastName: 'Cuenta', email: randomUUID() + '@example.com',
      phone: '1', passwordHash: reusableHash });
    const otherBefore = await stored(other.id);
    for (const field of ['id', '_id']) {
      assert.equal((await patchMe({ firstName: 'Intruso', [field]: other.id })).status, 400);
    }
    const response = await fetch(`${baseUrl}/api/auth/me?id=${other.id}&_id=${other.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${generateJWT(userId, 0)}` },
      body: JSON.stringify({ firstName: 'Solo mi cuenta' }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).user.id, userId);
    assert.equal((await stored(userId)).firstName, 'Solo mi cuenta');
    assert.equal((await fetch(`${baseUrl}/api/auth/me/${other.id}`, { method: 'PATCH' })).status, 404);
    assert.deepEqual(await stored(other.id), otherBefore);
  });

  for (const action of ['desactivar', 'eliminar']) {
    it('PATCH rechaza una cuenta que se acaba de ' + action + ' después de emitir JWT', async () => {
      const temporary = await UserModel.create({ firstName: 'Temporal', lastName: 'Cuenta', phone: '1',
        email: randomUUID() + '@example.com', passwordHash: reusableHash });
      const token = generateJWT(temporary.id, 0);
      if (action === 'desactivar') await UserModel.updateOne({ _id: temporary.id }, { active: false });
      else await UserModel.deleteOne({ _id: temporary.id });
      const count = await UserModel.countDocuments();
      assert.equal((await patchMe({ firstName: 'No permitido' }, token)).status, 401);
      assert.equal(await UserModel.countDocuments(), count);
    });

    it('PATCH cubre la carrera: ' + action + ' entre validateJWT y la escritura real', async () => {
      const temporary = await UserModel.create({ firstName: 'Carrera', lastName: 'Cuenta', phone: '1',
        email: randomUUID() + '@example.com', passwordHash: reusableHash });
      const original = UserModel.findOneAndUpdate;
      let called = false;
      const update = mock.method(UserModel, 'findOneAndUpdate', function(filter, changes, options) {
        called = true;
        assert.deepEqual(filter, { _id: temporary.id, active: true, tokenVersion: 0 });
        assert.deepEqual(changes, { $set: { firstName: 'No permitido' } });
        assert.deepEqual(options, { returnDocument: 'after', runValidators: true, upsert: false });
        return { select: async projection => {
          if (action === 'desactivar') await UserModel.updateOne({ _id: temporary.id }, { active: false });
          else await UserModel.deleteOne({ _id: temporary.id });
          return original.call(UserModel, filter, changes, options).select(projection);
        } };
      });
      try {
        const result = await patchMe({ firstName: 'No permitido' }, generateJWT(temporary.id, 0));
        assert.equal(result.status, 401);
        assert.equal(result.response.headers.get('www-authenticate'), 'Bearer');
        assert.equal(called, true);
      } finally { update.mock.restore(); }
      const document = await stored(temporary.id);
      if (action === 'desactivar') { assert.equal(document.active, false); assert.equal(document.firstName, 'Carrera'); }
      else assert.equal(document, null);
    });
  }

  it('PATCH ejecuta realmente los validadores de actualización de Mongoose', async () => {
    const before = await stored(userId);
    const original = UserModel.findOneAndUpdate;
    const update = mock.method(UserModel, 'findOneAndUpdate', function(filter, changes, options) {
      // Inyectar una violación del esquema después de la validación HTTP.
      return original.call(UserModel, filter, { $set: { ...changes.$set, firstName: '' } }, options);
    });
    try {
      assert.equal((await patchMe({ firstName: 'Válido' })).status, 400);
    } finally { update.mock.restore(); }
    assert.deepEqual(await stored(userId), before);
  });

  for (const [name, error, status] of [
    ['fallo de red MongoDB', new mongoose.mongo.MongoNetworkError('private-patch-error'), 503],
    ['selección de servidor MongoDB', new mongoose.mongo.MongoServerSelectionError('private-patch-error', {}), 503],
    ['fallo inesperado', new Error('private-patch-error'), 500],
  ]) {
    it('PATCH maneja ' + name + ' sin filtrar detalles ni modificar datos', async () => {
      const before = await stored(userId);
      const update = mock.method(UserModel, 'findOneAndUpdate', () => ({ select() { throw error; } }));
      try {
        assert.equal((await patchMe({ firstName: 'No guardar' })).status, status);
      } finally { update.mock.restore(); }
      assert.deepEqual(await stored(userId), before);
    });
  }

  it('PATCH responde 503 ante una desconexión real de MongoDB y se recupera', async () => {
    const token = generateJWT(userId, 0);
    await mongoose.disconnect();
    try {
      assert.equal((await patchMe({ phone: 'Sin conexión' }, token)).status, 503);
    } finally { await mongoose.connect(uri); }
    assert.equal((await patchMe({ phone: 'Conexión recuperada' }, token)).status, 200);
    assert.equal((await me(token)).status, 200);
  });

  it('PATCH está permitido por CORS y conserva GET /health', async () => {
    const response = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'OPTIONS', headers: { Origin: 'http://localhost:4200',
        'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'authorization,content-type' },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:4200');
    assert.ok(response.headers.get('access-control-allow-methods').split(',').includes('PATCH'));
    assert.match(response.headers.get('access-control-allow-headers'), /authorization/i);
    const updated = await patchMe({ phone: 'Prueba CORS' }, undefined, { headers: {
      Origin: 'http://localhost:4200', 'Content-Type': 'application/json', Authorization: `Bearer ${generateJWT(userId, 0)}`,
    } });
    assert.equal(updated.status, 200);
    assert.equal(updated.response.headers.get('access-control-allow-origin'), 'http://localhost:4200');
    assert.equal((await fetch(`${baseUrl}/api/health`)).status, 200);
  });

  async function credentials(kind, body, token = generateJWT(userId, 0), options = {}) {
    const response = await fetch(`${baseUrl}/api/auth/me/${kind}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...options,
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = await response.json();
    assert.deepEqual(Object.keys(data).sort(), ['msg', 'ok']);
    assert.equal(typeof data.msg, 'string');
    assert.equal(data.ok, response.status === 200);
    const serialized = JSON.stringify(data);
    for (const value of [password, reusableHash, token, secret.toString('base64'), 'private-credential-error', 'tokenVersion']) {
      if (value) assert.ok(!serialized.includes(value), 'Respuesta sin datos sensibles.');
    }
    if (response.status === 200) assert.deepEqual(data, {
      ok: true, msg: 'Credenciales actualizadas correctamente. Inicia sesión nuevamente.',
    });
    return { status: response.status, data, response };
  }
  const emailChange = (changes = {}) => ({ newEmail: randomUUID() + '@example.com', currentPassword: password, ...changes });
  const newPassword = '  Nueva 🔭 123  ';
  const passwordChange = (changes = {}) => ({ currentPassword: password, newPassword, confirmPassword: newPassword, ...changes });
  async function otherAccount(changes = {}) {
    return UserModel.create({ firstName: 'Otra', lastName: 'Cuenta', email: randomUUID() + '@example.com',
      phone: '1', passwordHash: reusableHash, ...changes });
  }

  it('JWT devuelve un contexto tipado y exige versión segura tanto al firmar como al verificar', async () => {
    assert.deepEqual(verifyJWT(generateJWT(userId, 0)), { userId, tokenVersion: 0 });
    for (const version of [undefined, null, '0', -1, 0.5, Number.MAX_SAFE_INTEGER + 1, Infinity]) {
      assert.throws(() => generateJWT(userId, version));
      const token = signed({ tokenVersion: version });
      assert.throws(() => verifyJWT(token));
      assert.equal((await me(token)).status, 401);
    }
    assert.equal((await me(signed({ tokenVersion: 1 }))).status, 401);
    const missing = signed({ tokenVersion: undefined });
    assert.equal((await credentials('email', emailChange(), missing)).status, 401);
    assert.equal((await credentials('password', passwordChange(), missing)).status, 401);
  });

  for (const version of [undefined, null, '0', -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    it('rechaza versión físicamente persistida inválida: ' + String(version) + ' sin inicializarla', async () => {
      const collection = UserModel.collection;
      if (version === undefined) await collection.updateOne({ _id: new mongoose.Types.ObjectId(userId) }, { $unset: { tokenVersion: '' } });
      else await collection.updateOne({ _id: new mongoose.Types.ObjectId(userId) }, { $set: { tokenVersion: version } });
      const before = await stored(userId);
      assert.equal((await requestLogin()).status, 401);
      assert.equal((await me(generateJWT(userId, 0))).status, 401);
      assert.equal((await patchMe({ phone: 'No guardar' })).status, 401);
      for (const kind of ['email', 'password']) {
        assert.equal((await credentials(kind, kind === 'email' ? emailChange() : passwordChange())).status, 401);
      }
      assert.deepEqual(await stored(userId), before);
    });
  }

  for (const version of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, null]) {
    it('el esquema rechaza tokenVersion ' + String(version), async () => {
      const user = new UserModel({ firstName: 'Demo', lastName: 'Cuenta', email: 'schema@example.com',
        phone: '1', passwordHash: reusableHash, tokenVersion: version });
      await assert.rejects(user.validate(), error => !!error.errors?.tokenVersion);
    });
  }

  for (const role of ['CLIENT_ROLE', 'ADMIN_ROLE']) {
    it('cambia correo propio para ' + role + ', conserva atributos e invalida todos los JWT anteriores', async () => {
      await UserModel.updateOne({ _id: userId }, { role });
      const other = await otherAccount(), otherToken = generateJWT(other.id, 0);
      const before = await stored(userId), count = await UserModel.countDocuments();
      const tokens = [generateJWT(userId, 0), (await requestLogin()).data.token];
      const target = randomUUID() + '@example.com';
      const result = await credentials('email', emailChange({ newEmail: '  ' + target.toUpperCase() + '  ' }), tokens[0]);
      assert.equal(result.status, 200);
      assert.deepEqual(await stored(userId), { ...before, email: target, tokenVersion: 1 });
      assert.equal(await UserModel.countDocuments(), count);
      for (const token of tokens) assert.equal((await me(token)).status, 401);
      assert.equal((await me(otherToken)).status, 200);
      assert.equal((await requestLogin()).status, 401);
      const fresh = await requestLogin({ email: target, password });
      assert.equal(fresh.status, 200);
      assert.equal(jwt.decode(fresh.data.token).tokenVersion, 1);
      assert.equal((await me(fresh.data.token)).status, 200);
      assert.ok(!Object.hasOwn(fresh.data.user, 'tokenVersion'));
    });
  }

  for (const role of ['CLIENT_ROLE', 'ADMIN_ROLE']) {
  it('cambia contraseña para ' + role + ', conserva espacios, símbolos y demás atributos', async () => {
    await UserModel.updateOne({ _id: userId }, { role });
    const other = await otherAccount(), otherToken = generateJWT(other.id, 0);
    const before = await stored(userId), old = generateJWT(userId, 0);
    assert.equal((await credentials('password', passwordChange(), old)).status, 200);
    const after = await stored(userId);
    assert.notEqual(after.passwordHash, before.passwordHash);
    assert.deepEqual({ ...after, passwordHash: before.passwordHash }, { ...before, tokenVersion: 1 });
    assert.equal(await argon2.verify(after.passwordHash, newPassword), true);
    assert.equal(await argon2.verify(after.passwordHash, newPassword.trim()), false);
    assert.equal(await argon2.verify(after.passwordHash, password), false);
    assert.match(after.passwordHash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    assert.equal((await me(old)).status, 401);
    assert.equal((await requestLogin()).status, 401);
    const fresh = await requestLogin({ email, password: newPassword });
    assert.equal(fresh.status, 200);
    assert.equal((await me(fresh.data.token)).status, 200);
    assert.equal(jwt.decode(fresh.data.token).tokenVersion, 1);
    for (const key of ['password', 'currentPassword', 'newPassword', 'confirmPassword']) assert.ok(!Object.hasOwn(after, key));
    assert.equal((await me(otherToken)).status, 200);
  });
  }

  for (const size of [8, 20]) {
    it('acepta nueva contraseña en el límite Unicode ' + size, async () => {
      const next = '🔭'.repeat(size);
      assert.equal((await credentials('password', passwordChange({ newPassword: next, confirmPassword: next }))).status, 200);
      assert.equal((await requestLogin({ email, password: next })).status, 200);
    });
  }

  for (const legacy of ['x', '🔭'.repeat(128)]) {
    it('permite confirmar contraseña anterior de ' + [...legacy].length + ' puntos sin política nueva', async () => {
      const oldHash = await argon2.hash(legacy, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
      await UserModel.updateOne({ _id: userId }, { passwordHash: oldHash });
      assert.equal((await credentials('password', passwordChange({ currentPassword: legacy }))).status, 200);
      assert.equal((await requestLogin({ email, password: newPassword })).status, 200);
    });
  }

  for (const kind of ['email', 'password']) {
    it(kind + ': contraseña actual incorrecta devuelve 403 sin revocar ni comprobar disponibilidad', async () => {
      const before = await stored(userId);
      const exists = mock.method(UserModel, 'exists', () => { throw Error('No debe consultar disponibilidad'); });
      try {
        const body = kind === 'email' ? emailChange({ currentPassword: 'Incorrecta' }) : passwordChange({ currentPassword: 'Incorrecta' });
        assert.equal((await credentials(kind, body)).status, 403);
      } finally { exists.mock.restore(); }
      assert.deepEqual(await stored(userId), before);
      assert.equal((await me(generateJWT(userId, 0))).status, 200);
    });

    for (const [label, body] of [
      ['ausente', undefined], ['vacío', {}], ['null', null], ['array', []],
      ['tipo incorrecto', kind === 'email' ? emailChange({ newEmail: 5 }) : passwordChange({ newPassword: 5 })],
      ['contraseña actual vacía', kind === 'email' ? emailChange({ currentPassword: '' }) : passwordChange({ currentPassword: '' })],
      ['contraseña actual larga', kind === 'email' ? emailChange({ currentPassword: '🔭'.repeat(129) }) : passwordChange({ currentPassword: '🔭'.repeat(129) })],
      ['contraseña actual objeto', kind === 'email' ? emailChange({ currentPassword: {} }) : passwordChange({ currentPassword: {} })],
    ]) {
      it(kind + ': rechaza cuerpo ' + label + ' sin escritura', async () => {
        const before = await stored(userId);
        assert.equal((await credentials(kind, body)).status, 400);
        assert.deepEqual(await stored(userId), before);
      });
    }

    it(kind + ': rechaza JSON mal formado y cuerpo demasiado grande con no-store', async () => {
      const before = await stored(userId);
      assert.equal((await credentials(kind, {}, undefined, { body: '{"currentPassword":' })).status, 400);
      assert.equal((await credentials(kind, { currentPassword: 'a'.repeat(110 * 1024) })).status, 413);
      assert.deepEqual(await stored(userId), before);
    });

    it(kind + ': rechaza tokens ausentes, manipulados, expirados y versiones revocadas', async () => {
      const now = Math.floor(Date.now() / 1000), body = kind === 'email' ? emailChange() : passwordChange();
      for (const token of [null, 'a.b.c', signed({}, {}, randomBytes(32)),
        signed({ iat: now - 1801, exp: now - 1 }), signed({ tokenVersion: 1 })]) {
        assert.equal((await credentials(kind, body, token)).status, 401);
      }
    });
  }

  for (const field of ['id', '_id', 'role', 'active', 'tokenVersion', '__v', 'createdAt', 'passwordHash',
    'firstName', 'phone', '$set', '$inc', '__proto__', 'newEmail.value']) {
    it('rechaza el campo ' + field + ' en ambos endpoints de credenciales', async () => {
      const before = await stored(userId);
      assert.equal((await credentials('email', emailChange({ [field]: 'Prohibido' }))).status, 400);
      assert.equal((await credentials('password', passwordChange({ [field]: 'Prohibido' }))).status, 400);
      assert.deepEqual(await stored(userId), before);
    });
  }

  it('rechaza correo sin formato y correo normalizado igual al actual', async () => {
    const before = await stored(userId);
    for (const target of ['', 'sin-arroba', 'a@b', ' CLIENTE@EXAMPLE.COM ']) {
      assert.equal((await credentials('email', emailChange({ newEmail: target }))).status, 400);
    }
    assert.deepEqual(await stored(userId), before);
  });

  for (const changes of [
    { newPassword: '🔭'.repeat(7), confirmPassword: '🔭'.repeat(7) },
    { newPassword: '🔭'.repeat(21), confirmPassword: '🔭'.repeat(21) },
    { confirmPassword: 'Distinta' },
    { newPassword: password, confirmPassword: password },
  ]) {
    it('rechaza nueva contraseña inválida o sin cambios: ' + Object.keys(changes).join(',') + [...changes.newPassword ?? ''].length, async () => {
      const before = await stored(userId);
      assert.equal((await credentials('password', passwordChange(changes))).status, 400);
      assert.deepEqual(await stored(userId), before);
    });
  }

  for (const race of [false, true]) {
    it('correo duplicado ' + (race ? 'por E11000 real' : 'por disponibilidad') + ' no cambia versión ni hash', async () => {
      const other = await otherAccount(), before = await stored(userId);
      const exists = race ? mock.method(UserModel, 'exists', async () => null) : null;
      try {
        assert.equal((await credentials('email', emailChange({ newEmail: other.email }))).status, 409);
      } finally { exists?.mock.restore(); }
      assert.deepEqual(await stored(userId), before);
      assert.equal((await me(generateJWT(userId, 0))).status, 200);
    });
  }

  for (const kinds of [['email', 'email'], ['password', 'password'], ['email', 'password']]) {
    it('solo confirma un cambio simultáneo ' + kinds.join('/') + ' de la misma versión', async () => {
      const before = await stored(userId), count = await UserModel.countDocuments();
      const results = await Promise.all(kinds.map(kind => credentials(kind, kind === 'email' ? emailChange() : passwordChange())));
      assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
      const after = await stored(userId);
      assert.equal(after.tokenVersion, 1);
      const emailChanged = after.email !== before.email, passwordChanged = after.passwordHash !== before.passwordHash;
      assert.ok(emailChanged !== passwordChanged);
      assert.equal(await UserModel.countDocuments(), count);
      assert.equal((await me(generateJWT(userId, 0))).status, 401);
    });
  }

  for (const kind of ['email', 'password']) {
    it('Login no emite token si ' + kind + ' cambia después de capturar las credenciales', async () => {
      const original = UserModel.findOne;
      let changed = false;
      const hash = await argon2.hash(newPassword, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
      const find = mock.method(UserModel, 'findOne', function(filter, ...args) {
        const query = original.call(UserModel, filter, ...args);
        if (filter.email === email && !filter.passwordHash) {
          const lean = query.lean.bind(query);
          query.lean = async (...options) => {
            const snapshot = await lean(...options);
            changed = true;
            await UserModel.updateOne({ _id: userId }, {
              $set: kind === 'email' ? { email: 'nuevo-' + email } : { passwordHash: hash },
              $inc: { tokenVersion: 1 },
            });
            return snapshot;
          };
        }
        return query;
      });
      try {
        const result = await requestLogin();
        assert.equal(changed, true);
        assert.equal(result.status, 401);
        assert.ok(!Object.hasOwn(result.data, 'token'));
      } finally { find.mock.restore(); }
      const next = await requestLogin({ email: kind === 'email' ? 'nuevo-' + email : email,
        password: kind === 'password' ? newPassword : password });
      assert.equal(next.status, 200);
      assert.equal(jwt.decode(next.data.token).tokenVersion, 1);
    });
  }

  it('un cambio posterior a la última comprobación de Login deja su token anterior inutilizable', async () => {
    const original = UserModel.findOne;
    const find = mock.method(UserModel, 'findOne', function(filter, ...args) {
      const query = original.call(UserModel, filter, ...args);
      if (filter.passwordHash && filter.tokenVersion === 0) {
        const lean = query.lean.bind(query);
        query.lean = async (...options) => {
          const snapshot = await lean(...options);
          await UserModel.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
          return snapshot;
        };
      }
      return query;
    });
    let token;
    try {
      const login = await requestLogin(); assert.equal(login.status, 200); token = login.data.token;
      assert.equal(jwt.decode(token).tokenVersion, 0);
    } finally { find.mock.restore(); }
    assert.equal((await me(token)).status, 401);
  });

  for (const kind of ['email', 'password']) {
    it(kind + ': rechaza versión que cambia entre middleware y lectura de credenciales', async () => {
      const original = UserModel.findById; let changed = false;
      const find = mock.method(UserModel, 'findById', function(...args) {
        const query = original.apply(UserModel, args), lean = query.lean.bind(query);
        query.lean = async (...options) => {
          const snapshot = await lean(...options);
          if (!changed) { changed = true; await UserModel.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } }); }
          return snapshot;
        };
        return query;
      });
      try { assert.equal((await credentials(kind, kind === 'email' ? emailChange() : passwordChange())).status, 401); }
      finally { find.mock.restore(); }
      assert.equal((await stored(userId)).email, email);
      assert.equal((await stored(userId)).passwordHash, reusableHash);
    });
  }

  it('PATCH personal no escribe si tokenVersion se revoca tras validateJWT', async () => {
    const before = await stored(userId), original = UserModel.findOneAndUpdate;
    const update = mock.method(UserModel, 'findOneAndUpdate', function(filter, changes, options) {
      assert.equal(filter.tokenVersion, 0);
      return { select: async projection => {
        await UserModel.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
        return original.call(UserModel, filter, changes, options).select(projection);
      } };
    });
    try { assert.equal((await patchMe({ firstName: 'No guardar' })).status, 401); }
    finally { update.mock.restore(); }
    assert.deepEqual(await stored(userId), { ...before, tokenVersion: 1 });
  });

  for (const action of ['eliminar', 'desactivar', 'revocar', 'conflicto']) {
    it('detecta ' + action + ' entre verificación y escritura de credenciales', async () => {
      const before = await stored(userId), original = UserModel.findOneAndUpdate;
      const update = mock.method(UserModel, 'findOneAndUpdate', function(filter, changes, options) {
        assert.deepEqual(filter, { _id: userId, active: true, tokenVersion: 0, passwordHash: reusableHash, email });
        assert.deepEqual(Object.keys(changes).sort(), ['$inc', '$set']);
        assert.deepEqual(changes.$inc, { tokenVersion: 1 });
        assert.deepEqual(options, { returnDocument: 'after', runValidators: true, upsert: false });
        return { select: async projection => {
          if (action === 'eliminar') await UserModel.deleteOne({ _id: userId });
          else if (action === 'desactivar') await UserModel.updateOne({ _id: userId }, { active: false });
          else if (action === 'revocar') await UserModel.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
          else await UserModel.updateOne({ _id: userId }, { email: 'externo-' + email });
          return original.call(UserModel, filter, changes, options).select(projection);
        } };
      });
      try { assert.equal((await credentials('password', passwordChange())).status, action === 'conflicto' ? 409 : 401); }
      finally {
        update.mock.restore();
        if (action === 'eliminar') await UserModel.collection.insertOne(before); // Solo fixture aislada.
      }
      assert.equal((await stored(userId)).passwordHash, reusableHash);
    });
  }

  it('rechaza incremento por encima de MAX_SAFE_INTEGER y acepta exactamente el último seguro', async () => {
    await UserModel.updateOne({ _id: userId }, { tokenVersion: Number.MAX_SAFE_INTEGER - 1 });
    const old = generateJWT(userId, Number.MAX_SAFE_INTEGER - 1);
    assert.equal((await credentials('email', emailChange(), old)).status, 200);
    const before = await stored(userId);
    assert.equal(before.tokenVersion, Number.MAX_SAFE_INTEGER);
    const max = generateJWT(userId, Number.MAX_SAFE_INTEGER);
    assert.equal((await me(max)).status, 200);
    assert.equal((await credentials('password', passwordChange(), max)).status, 409);
    assert.deepEqual(await stored(userId), before);
  });

  it('ignora IDs de query y rechaza selección de otra cuenta por body o params', async () => {
    const other = await otherAccount(), before = await stored(other.id);
    for (const field of ['id', '_id']) {
      assert.equal((await credentials('email', emailChange({ [field]: other.id }))).status, 400);
      assert.equal((await credentials('password', passwordChange({ [field]: other.id }))).status, 400);
    }
    const response = await fetch(`${baseUrl}/api/auth/me/email?id=${other.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + generateJWT(userId, 0) },
      body: JSON.stringify(emailChange()),
    });
    assert.equal(response.status, 200);
    assert.equal((await fetch(`${baseUrl}/api/auth/me/password/${other.id}`, { method: 'PATCH' })).status, 404);
    assert.deepEqual(await stored(other.id), before);
  });

  it('comparte cinco fallos 403 por cuenta/IP entre ambos endpoints sin revocar el JWT', async () => {
    for (let index = 0; index < 5; index++) {
      const kind = index % 2 ? 'email' : 'password';
      const body = kind === 'email' ? emailChange({ currentPassword: 'Incorrecta' }) : passwordChange({ currentPassword: 'Incorrecta' });
      assert.equal((await credentials(kind, body)).status, 403);
    }
    const blocked = await credentials('email', emailChange());
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.response.headers.get('retry-after')) > 0);
    assert.equal((await me(generateJWT(userId, 0))).status, 200);
    assert.equal((await patchMe({ phone: 'Público para mi cuenta' })).status, 200);
  });

  it('diez solicitudes por cuenta comparten cupo y los errores 400/409 no consumen el cupo de contraseña incorrecta', async () => {
    for (let index = 0; index < 10; index++) {
      const kind = index % 2 ? 'email' : 'password';
      const body = kind === 'email' ? emailChange({ newEmail: email }) :
        passwordChange({ newPassword: password, confirmPassword: password });
      assert.equal((await credentials(kind, body)).status, 400);
    }
    const blocked = await credentials('password', passwordChange());
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.response.headers.get('retry-after')) > 0);
  });

  it('treinta solicitudes por IP se cuentan antes del parser sin afectar Registro, Login, /me o Health', async () => {
    for (let index = 0; index < 30; index++) {
      assert.equal((await credentials(index % 2 ? 'email' : 'password', {}, null, {
        body: '{', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.' + index },
      })).status, 400);
    }
    const blocked = await credentials('password', passwordChange());
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.response.headers.get('retry-after')) > 0);
    assert.equal((await requestLogin()).status, 200);
    assert.equal((await me(generateJWT(userId, 0))).status, 200);
    assert.equal((await patchMe({ phone: 'No limitado' })).status, 200);
    const register = await fetch(baseUrl + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'Demo', lastName: 'Cuenta', email: randomUUID() + '@example.com',
        phone: '1', password, confirmPassword: password }) });
    assert.equal(register.status, 201);
    assert.equal((await fetch(baseUrl + '/api/health')).status, 200);
  });

  it('reserva concurrentemente cupo de confirmación y no permite evadirlo con solicitudes paralelas', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, index) => credentials(index % 2 ? 'email' : 'password',
      index % 2 ? emailChange({ currentPassword: 'Incorrecta' }) : passwordChange({ currentPassword: 'Incorrecta' }))));
    assert.equal(results.filter(result => result.status === 403).length, 5);
    assert.equal(results.filter(result => result.status === 429).length, 3);
  });

  for (const kind of ['email', 'password']) {
    it(kind + ': CORS permite PATCH y no expone datos privados', async () => {
      const response = await fetch(`${baseUrl}/api/auth/me/${kind}`, { method: 'OPTIONS', headers: {
        Origin: 'http://localhost:4200', 'Access-Control-Request-Method': 'PATCH',
        'Access-Control-Request-Headers': 'authorization,content-type',
      } });
      assert.equal(response.status, 204);
      assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:4200');
      assert.ok(response.headers.get('access-control-allow-methods').split(',').includes('PATCH'));
      assert.match(response.headers.get('access-control-allow-headers'), /authorization/i);
    });
    for (const [label, error, status] of [
      ['inesperado', new Error('private-credential-error'), 500],
      ['red MongoDB', new mongoose.mongo.MongoNetworkError('private-credential-error'), 503],
    ]) {
      it(kind + ': error ' + label + ' no escribe parcialmente ni filtra detalles', async () => {
        const before = await stored(userId);
        const update = mock.method(UserModel, 'findOneAndUpdate', () => ({ select() { throw error; } }));
        try { assert.equal((await credentials(kind, kind === 'email' ? emailChange() : passwordChange())).status, status); }
        finally { update.mock.restore(); }
        assert.deepEqual(await stored(userId), before);
      });
    }
  }

  it('desconexión real devuelve 503 y permite recuperarse sin invalidación artificial', async () => {
    const token = generateJWT(userId, 0);
    await mongoose.disconnect();
    try {
      assert.equal((await credentials('email', emailChange(), token)).status, 503);
      assert.equal((await credentials('password', passwordChange(), token)).status, 503);
    } finally { await mongoose.connect(uri); }
    assert.equal((await me(token)).status, 200);
  });

  for (const kind of ['email', 'password']) {
    for (const action of ['desactivar', 'eliminar']) {
      it(kind + ': no permite ' + action + ' una cuenta y seguir utilizando su JWT', async () => {
        const other = await otherAccount(), token = generateJWT(other.id, 0);
        if (action === 'eliminar') await UserModel.deleteOne({ _id: other.id });
        else await UserModel.updateOne({ _id: other.id }, { active: false });
        const count = await UserModel.countDocuments();
        assert.equal((await credentials(kind, kind === 'email' ? emailChange() : passwordChange(), token)).status, 401);
        assert.equal(await UserModel.countDocuments(), count);
      });
    }
  }

  it('el cupo de contraseña incorrecta no conserva respuestas 400, 409, 500 ni 503', async () => {
    const other = await otherAccount();
    assert.equal((await credentials('email', emailChange({ newEmail: email }))).status, 400);
    assert.equal((await credentials('email', emailChange({ newEmail: other.email }))).status, 409);
    for (const [error, status] of [[new Error('private-credential-error'), 500],
      [new mongoose.mongo.MongoNetworkError('private-credential-error'), 503]]) {
      const update = mock.method(UserModel, 'findOneAndUpdate', () => ({ select() { throw error; } }));
      try { assert.equal((await credentials('email', emailChange())).status, status); }
      finally { update.mock.restore(); }
    }
    for (let index = 0; index < 5; index++) {
      const kind = index % 2 ? 'email' : 'password';
      assert.equal((await credentials(kind, kind === 'email'
        ? emailChange({ currentPassword: 'Incorrecta' }) : passwordChange({ currentPassword: 'Incorrecta' }))).status, 403);
    }
    assert.equal((await credentials('password', passwordChange())).status, 429);
    assert.equal((await me(generateJWT(userId, 0))).status, 200);
  });
});
