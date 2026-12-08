import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { Server } from '../dist/models/server.js';
import { UserModel } from '../dist/models/user.model.js';
import { generateJWT } from '../dist/helpers/jwt.helper.js';
import { loginIpLimit } from '../dist/middlewares/login-rate-limit.middleware.js';
import { updateUser, deactivateUser } from '../dist/controllers/user.controller.js';

// Comprobar una base nueva con el driver antes de que Mongoose pueda crear colecciones.
const sourceUri = process.env.TEST_MONGODB_URI;
if (!sourceUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/pizzas_nibiru_register_test_[a-f0-9]+$/.test(sourceUri)) {
  throw new Error('TEST_MONGODB_URI debe apuntar a una base local nueva pizzas_nibiru_register_test_<hex>.');
}
const uri = sourceUri.replace('/pizzas_nibiru_register_test_', '/pizzas_nibiru_user_test_');
const databaseName = uri.slice(uri.lastIndexOf('/') + 1);
const secret = randomBytes(32), issuer = 'nibiru-user-test', audience = 'nibiru-user-api-test';
const password = '  Nibiru 🔭 demo ';
const root = '/api/admin/users';
let server, baseUrl, admin, client, otherAdmin, adminToken, clientToken, originals;
const rawUser = id => UserModel.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });
const sameId = (value, id) => String(value) === id;

async function send(path, { method = 'GET', token, body, raw, headers = {} } = {}) {
  const response = await fetch(baseUrl + path, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text();
  if (path.startsWith(root)) {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    for (const hidden of ['passwordHash', 'tokenVersion', '"password"', '"token"', '"_id"', '__v', '$argon2', password, 'private-user-error']) {
      assert.ok(!JSON.stringify(data).includes(hidden), 'No filtrar: ' + hidden);
    }
    if (response.status >= 400) {
      assert.deepEqual(Object.keys(data).sort(), ['msg', 'ok']); assert.equal(data.ok, false);
    }
  }
  return { status: response.status, data, response };
}

async function register(changes = {}) {
  const email = changes.email ?? `${randomUUID()}@example.com`;
  assert.equal((await send('/api/auth/register', { method: 'POST', body: {
    firstName: 'Ana', lastName: 'Pérez', email, phone: '+52 libre', password, confirmPassword: password, ...changes,
  } })).status, 201);
  return UserModel.findOne({ email: email.trim().toLowerCase() }).lean();
}

function assertDto(user) {
  assert.deepEqual(Object.keys(user).sort(), ['active', 'email', 'firstName', 'id', 'lastName', 'phone', 'role']);
  assert.match(user.id, /^[a-f\d]{24}$/); assert.equal(typeof user.active, 'boolean');
  assert.ok(['CLIENT_ROLE', 'ADMIN_ROLE'].includes(user.role));
}

function contextResponse(locals = {}) {
  return { locals, statusCode: 200, headers: {}, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; } };
}

// Insertar un cambio determinista después de la lectura o antes de ejecutar la escritura real.
function beforeTargetWrite(action) {
  const original = UserModel.findOneAndUpdate;
  let used = false;
  return mock.method(UserModel, 'findOneAndUpdate', function(filter, ...args) {
    const query = original.call(UserModel, filter, ...args);
    if (sameId(filter._id, client.id) && filter.role === 'CLIENT_ROLE') {
      const lean = query.lean.bind(query);
      query.lean = async (...options) => {
        if (!used) { used = true; await action(); }
        return lean(...options);
      };
    }
    return query;
  });
}

function afterTargetRead(action) {
  const original = UserModel.findById;
  let used = false;
  return mock.method(UserModel, 'findById', function(id, ...args) {
    const query = original.call(UserModel, id, ...args);
    if (sameId(id, client.id)) {
      const lean = query.lean.bind(query);
      query.lean = async (...options) => {
        const snapshot = await lean(...options);
        if (!used) { used = true; await action(); }
        return snapshot;
      };
    }
    return query;
  });
}

describe('Administración de usuarios registrados en MongoDB real aislado', { concurrency: false }, () => {
  before(async () => {
    process.env.JWT_SECRET = secret.toString('base64'); process.env.JWT_ISSUER = issuer;
    process.env.JWT_AUDIENCE = audience; process.env.JWT_TTL_SECONDS = '1800';
    const inspection = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try {
      await inspection.connect();
      assert.equal((await inspection.db().listCollections().toArray()).length, 0, 'La base debe ser nueva antes de iniciar Mongoose.');
      assert.equal(mongoose.connection.readyState, 0);
    } finally { await inspection.close(); }
    process.env.MONGODB_URI = uri; process.env.PORT = '0'; process.env.CORS_ORIGIN = 'http://localhost:4200';
    server = await new Server().start(); baseUrl = `http://127.0.0.1:${server.address().port}`;
    assert.equal(await UserModel.countDocuments(), 0, 'El servidor no crea cuentas automáticamente.');
    for (const email of ['admin-user@example.com', 'cliente-user@example.com', 'otro-admin-user@example.com']) await register({ email });
    // Preparación exclusiva de pruebas: la API no tiene creación ni promoción de administradores.
    await UserModel.updateMany({ email: { $in: ['admin-user@example.com', 'otro-admin-user@example.com'] } }, {
      $set: { role: 'ADMIN_ROLE' }, $inc: { tokenVersion: 1 },
    });
    for (const [email, isAdmin] of [['admin-user@example.com', true], ['cliente-user@example.com', false]]) {
      const result = await send('/api/auth/login', { method: 'POST', body: { email, password } });
      assert.equal(result.status, 200);
      if (isAdmin) { admin = result.data.user; adminToken = result.data.token; }
      else { client = result.data.user; clientToken = result.data.token; }
    }
    const other = await UserModel.findOne({ email: 'otro-admin-user@example.com' }).lean();
    otherAdmin = { id: other._id.toString() };
    originals = await UserModel.collection.find({}).toArray();
  });

  beforeEach(async () => {
    mock.restoreAll();
    assert.equal(mongoose.connection.name, databaseName, 'Nunca limpiar otra base.');
    await UserModel.collection.deleteMany({});
    await UserModel.collection.insertMany(originals.map(user => ({ ...user })));
    for (const ip of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) loginIpLimit.resetKey(ip);
  });

  after(async () => {
    mock.restoreAll(); if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    // No eliminar bases; conservar únicamente los datos ficticios de esta ejecución.
  });

  for (const [method, path, body] of [['GET', root], ['GET', root + '/target'], ['PATCH', root + '/target', { phone: 'Nueva' }], ['DELETE', root + '/target']]) {
    it(method + ' exige autenticación y rol administrativo', async () => {
      const url = path.replace('target', client.id), before = await rawUser(client.id);
      assert.equal((await send(url, { method, body })).status, 401);
      assert.equal((await send(url, { method, body, token: clientToken })).status, 403);
      assert.deepEqual(await rawUser(client.id), before);
    });
  }

  for (const kind of ['inválido', 'firma ajena', 'expirado', 'revocado', 'inactivo', 'rol perdido']) {
    it('rechaza JWT ' + kind, async () => {
      let token = adminToken;
      const sign = (key = secret, expiresIn = 1800) => jwt.sign({ tokenVersion: 1 }, key, { algorithm: 'HS256',
        subject: admin.id, issuer, audience, expiresIn });
      if (kind === 'inválido') token = 'incorrecto';
      if (kind === 'firma ajena') token = sign(randomBytes(32));
      if (kind === 'expirado') token = sign(secret, -1);
      if (kind === 'revocado') await UserModel.updateOne({ _id: admin.id }, { $inc: { tokenVersion: 1 } });
      if (kind === 'inactivo') await UserModel.updateOne({ _id: admin.id }, { active: false });
      if (kind === 'rol perdido') await UserModel.updateOne({ _id: admin.id }, { role: 'CLIENT_ROLE' });
      for (const method of ['GET', 'PATCH', 'DELETE']) {
        const result = await send(root + '/' + client.id, { method, token, ...(method === 'PATCH' ? { body: { phone: 'No' } } : {}) });
        assert.equal(result.status, kind === 'rol perdido' ? 403 : 401);
      }
    });
  }

  it('lista todas las cuentas y consulta activos, inactivos y administradores con DTO exacto', async () => {
    await UserModel.updateOne({ _id: client.id }, { active: false });
    await UserModel.updateOne({ _id: otherAdmin.id }, { active: false });
    const list = await send(root, { token: adminToken }); assert.equal(list.status, 200); assert.equal(list.data.users.length, 3);
    for (const user of list.data.users) {
      assertDto(user); const detail = await send(root + '/' + user.id.toUpperCase(), { token: adminToken });
      assert.equal(detail.status, 200); assert.deepEqual(detail.data, { ok: true, user });
    }
  });

  it('proyecta lecturas y convierte el DTO sin depender de transformaciones del documento', async () => {
    const original = UserModel.find, projections = [];
    mock.method(UserModel, 'find', function(...args) {
      const query = original.apply(UserModel, args), select = query.select.bind(query);
      query.select = fields => { projections.push(fields); return select(fields); }; return query;
    });
    const result = await send(root, { token: adminToken });
    assert.equal(result.status, 200); assert.deepEqual(projections, ['firstName lastName email phone role active']);
    assert.ok((await rawUser(client.id)).passwordHash.startsWith('$argon2id$'));
  });

  it('ordena por apellidos, nombre e ID, sin recortar resultados', async () => {
    const a = await register({ firstName: 'Orden Ana', lastName: 'Álvarez' });
    const b = await register({ firstName: 'Orden ana', lastName: 'Álvarez' });
    const c = await register({ firstName: 'Orden Zeta', lastName: 'Álvarez' });
    const d = await register({ firstName: 'Orden Ana', lastName: 'Zeta' });
    const result = await send(root + '?q=orden', { token: adminToken });
    assert.deepEqual(result.data.users.map(user => user.id), [a, b].map(user => String(user._id)).sort().concat(String(c._id), String(d._id)));
    assert.deepEqual((await send(root + '?q=no-hay-coincidencias', { token: adminToken })).data, { ok: true, users: [] });
  });

  it('busca parcialmente en nombre, apellidos o correo y combina los filtros mediante AND', async () => {
    await UserModel.updateOne({ _id: client.id }, { firstName: 'Verónica', lastName: 'Montalvo', active: false });
    for (const q of ['ERÓN', 'NTAL', 'ENTE-USER@']) {
      const result = await send(root + '?q=' + encodeURIComponent(q) + '&role=CLIENT_ROLE&active=false', { token: adminToken });
      assert.equal(result.status, 200); assert.deepEqual(result.data.users.map(user => user.id), [client.id]);
    }
    assert.deepEqual((await send(root + '?q=Montalvo&active=true', { token: adminToken })).data.users, []);
    assert.equal((await send(root + '?role=ADMIN_ROLE&active=true', { token: adminToken })).data.users.length, 2);
  });

  it('escapa todos los metacaracteres y cuenta puntos Unicode de q', async () => {
    const text = '.*+?^${}()|[]\\';
    await UserModel.updateOne({ _id: client.id }, { firstName: 'Literal ' + text });
    const result = await send(root + '?q=' + encodeURIComponent(text), { token: adminToken });
    assert.equal(result.status, 200); assert.deepEqual(result.data.users.map(user => user.id), [client.id]);
    assert.equal((await send(root + '?q=' + encodeURIComponent('🔭'.repeat(100)), { token: adminToken })).status, 200);
    assert.equal((await send(root + '?q=' + encodeURIComponent('🔭'.repeat(101)), { token: adminToken })).status, 400);
  });

  it('busca NUL literalmente sin enviarlo incrustado en el patrón de MongoDB', async () => {
    await UserModel.updateOne({ _id: client.id }, { firstName: 'Nombre\0literal' });
    const result = await send(root + '?q=' + encodeURIComponent('\0'), { token: adminToken });
    assert.equal(result.status, 200); assert.deepEqual(result.data.users.map(user => user.id), [client.id]);
  });

  for (const query of ['q=', 'q=%20%20', 'q=x&q=x', 'q[]=ana', 'q[$ne]=x', 'q=a&role=CLIENT_ROLE&role=CLIENT_ROLE',
    'role=admin', 'role=', 'role[]=ADMIN_ROLE', 'role[$ne]=x', 'active=TRUE', 'active=1', 'active=', 'active=null',
    'active=true&active=false', 'active=true&active=true', 'active[]=true', 'active[$ne]=true', '$where=1',
    'passwordHash=x', 'tokenVersion=0', 'email=x', 'limit=1', 'q=x&unknown=y']) {
    it('rechaza filtros inválidos: ' + query, async () => {
      assert.equal((await send(root + '?' + query, { token: adminToken })).status, 400);
    });
  }

  for (const id of ['123', 'g'.repeat(24), 'a'.repeat(23), 'a'.repeat(25), 'abcdefghijkl', '%20' + 'a'.repeat(24)]) {
    it('valida estrictamente el ID ' + id, async () => {
      for (const method of ['GET', 'PATCH', 'DELETE']) assert.equal((await send(root + '/' + id, {
        method, token: adminToken, ...(method === 'PATCH' ? { body: { phone: 'Otra' } } : {}),
      })).status, 400);
    });
  }

  it('distingue documento inexistente y rechaza queries en detalle y escrituras', async () => {
    const absent = new mongoose.Types.ObjectId();
    for (const method of ['GET', 'PATCH', 'DELETE']) {
      const args = { method, token: adminToken, ...(method === 'PATCH' ? { body: { phone: 'Otra' } } : {}) };
      assert.equal((await send(root + '/' + absent, args)).status, 404);
      assert.equal((await send(root + '/' + client.id + '?active=true', args)).status, 400);
    }
    for (const body of [{}, { active: false }, null]) assert.equal((await send(root + '/' + client.id, { method: 'DELETE', token: adminToken, body })).status, 400);
  });

  for (const body of [{}, null, [], 'texto', 1, { firstName: ' ' }, { lastName: '' }, { phone: '\t' }, { firstName: 123 },
    { lastName: [] }, { phone: { $ne: '' } }, { active: 'false' }, { active: 0 }, { active: null }, { firstName: 'Cambio', active: 'true' }]) {
    it('rechaza cuerpo inválido sin cambios parciales: ' + JSON.stringify(body), async () => {
      const before = await rawUser(client.id);
      assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body })).status, 400);
      assert.deepEqual(await rawUser(client.id), before);
    });
  }

  for (const field of ['email', 'password', 'confirmPassword', 'passwordHash', 'role', 'tokenVersion', 'id', '_id', '__v', '$set', '$inc', 'unknown']) {
    it('rechaza el campo administrativo no permitido: ' + field, async () => {
      const before = await rawUser(client.id);
      assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { firstName: 'No guardar', [field]: 'No permitido' } })).status, 400);
      assert.deepEqual(await rawUser(client.id), before);
    });
  }

  it('edita parcialmente con trim y conserva credenciales, versión y opciones seguras', async () => {
    const before = await rawUser(client.id), original = UserModel.findOneAndUpdate;
    const spy = mock.method(UserModel, 'findOneAndUpdate', (...args) => original.apply(UserModel, args));
    const result = await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { phone: '  extensión libre  ' } });
    assert.equal(result.status, 200); assert.equal(result.data.msg, 'Usuario actualizado correctamente.'); assertDto(result.data.user);
    assert.deepEqual(await rawUser(client.id), { ...before, phone: 'extensión libre' });
    const [filter, update, options] = spy.mock.calls[0].arguments;
    assert.equal(filter.role, 'CLIENT_ROLE'); assert.equal(filter.active, true); assert.equal(filter.tokenVersion, 0);
    for (const field of ['firstName', 'lastName', 'phone', 'email']) assert.equal(filter[field], before[field]);
    assert.deepEqual(update, { $set: { phone: 'extensión libre' } });
    assert.deepEqual(options, { returnDocument: 'after', runValidators: true, upsert: false });
  });

  it('edita los datos personales de un cliente inactivo sin reactivarlo ni imponer formatos nuevos', async () => {
    await UserModel.updateOne({ _id: client.id }, { active: false }); const before = await rawUser(client.id);
    const body = { firstName: ' Nombre '.repeat(50).trim(), lastName: ' Nuevo apellido ', phone: ' teléfono libre ' };
    const result = await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body });
    assert.equal(result.status, 200); assert.equal(result.data.user.active, false);
    assert.deepEqual(await rawUser(client.id), { ...before, ...Object.fromEntries(Object.entries(body).map(([key, value]) => [key, value.trim()])) });
  });

  it('no crea cuentas por ningún método o ruta administrativa ni expone un router público', async () => {
    const count = await UserModel.countDocuments();
    for (const path of [root, root + '/' + client.id, root + '/register', root + '/create']) {
      assert.equal((await send(path, { method: 'POST', token: adminToken, body: { firstName: 'No crear' } })).status, 404);
    }
    assert.equal((await send(root + '/' + client.id, { method: 'PUT', token: adminToken, body: { phone: 'No' } })).status, 404);
    for (const path of ['/api/users', '/api/users/' + client.id]) assert.equal((await send(path)).status, 404);
    assert.equal(await UserModel.countDocuments(), count);
  });

  for (const own of [true, false]) it('protege el administrador ' + (own ? 'propio' : 'ajeno') + ' incluso inactivo', async () => {
    const id = own ? admin.id : otherAdmin.id;
    for (const active of own ? [true] : [true, false]) {
      await UserModel.updateOne({ _id: id }, { active }); const before = await rawUser(id);
      for (const [method, body] of [['PATCH', { phone: 'No' }], ['PATCH', { active: !active }], ['DELETE', undefined]]) {
        assert.equal((await send(root + '/' + id, { method, token: adminToken, body })).status, 403);
        assert.deepEqual(await rawUser(id), before);
      }
    }
    assert.equal((await send('/api/auth/me', { method: 'PATCH', token: adminToken, body: { firstName: 'Mi cuenta' } })).status, 200);
  });

  it('el módulo no puede retirar al único administrador activo', async () => {
    await UserModel.updateOne({ _id: otherAdmin.id }, { active: false });
    assert.equal(await UserModel.countDocuments({ role: 'ADMIN_ROLE', active: true }), 1);
    assert.equal((await send(root + '/' + admin.id, { method: 'DELETE', token: adminToken })).status, 403);
    assert.equal(await UserModel.countDocuments({ role: 'ADMIN_ROLE', active: true }), 1);
  });

  it('desactiva lógicamente, repite DELETE sin otro incremento y conserva datos y ObjectId', async () => {
    const before = await rawUser(client.id), methods = ['deleteOne', 'deleteMany', 'findOneAndDelete', 'findByIdAndDelete'];
    const deletes = methods.map(method => mock.method(UserModel, method, () => { throw new Error('No eliminar físicamente'); }));
    for (let i = 0; i < 3; i++) {
      const result = await send(root + '/' + client.id, { method: 'DELETE', token: adminToken });
      assert.equal(result.status, 200); assert.equal(result.data.msg, 'Usuario desactivado correctamente.'); assert.equal(result.data.user.active, false);
      assert.deepEqual(await rawUser(client.id), { ...before, active: false, tokenVersion: 1 });
    }
    assert.equal(deletes.reduce((n, spy) => n + spy.mock.callCount(), 0), 0);
  });

  it('PATCH personal y desactivación son una actualización atómica, con un único incremento', async () => {
    const before = await rawUser(client.id);
    const body = { firstName: '  Nueva  ', lastName: ' Familia ', phone: ' 444 ', active: false };
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body })).status, 200);
    const expected = { ...before, firstName: 'Nueva', lastName: 'Familia', phone: '444', active: false, tokenVersion: 1 };
    assert.deepEqual(await rawUser(client.id), expected);
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { active: false } })).status, 200);
    assert.deepEqual(await rawUser(client.id), expected);
  });

  it('revoca el JWT, impide Login inactivo y reactiva sin rehabilitar tokens ni liberar el correo', async () => {
    assert.equal((await send(root + '/' + client.id, { method: 'DELETE', token: adminToken })).status, 200);
    assert.equal((await send('/api/auth/me', { token: clientToken })).status, 401);
    assert.equal((await send('/api/auth/login', { method: 'POST', body: { email: client.email, password } })).status, 401);
    assert.equal((await send('/api/auth/register', { method: 'POST', body: {
      firstName: 'Otra', lastName: 'Persona', phone: '123', email: client.email, password, confirmPassword: password,
    } })).status, 409);
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { active: true } })).status, 200);
    assert.equal((await rawUser(client.id)).tokenVersion, 1);
    assert.equal((await send('/api/auth/me', { token: clientToken })).status, 401);
    const login = await send('/api/auth/login', { method: 'POST', body: { email: client.email, password } });
    assert.equal(login.status, 200); assert.equal(jwt.decode(login.data.token).tokenVersion, 1);
    assert.equal((await send('/api/auth/me', { token: login.data.token })).status, 200);
  });

  for (const version of [undefined, null, -1, 1.5, '0', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) it('no oculta una versión persistida inválida: ' + String(version), async () => {
    await UserModel.collection.updateOne({ _id: new mongoose.Types.ObjectId(client.id) }, version === undefined ? { $unset: { tokenVersion: '' } } : { $set: { tokenVersion: version } });
    const before = await rawUser(client.id);
    for (const [method, body] of [['DELETE', undefined], ['PATCH', { active: false, firstName: 'No' }], ['PATCH', { active: true }], ['PATCH', { phone: 'No' }]]) {
      assert.equal((await send(root + '/' + client.id, { method, body, token: adminToken })).status, 409);
      assert.deepEqual(await rawUser(client.id), before);
    }
  });

  it('acepta el último incremento seguro y rechaza desbordar sin cambios personales parciales', async () => {
    await UserModel.updateOne({ _id: client.id }, { tokenVersion: Number.MAX_SAFE_INTEGER - 1 });
    assert.equal((await send(root + '/' + client.id, { method: 'DELETE', token: adminToken })).status, 200);
    assert.equal((await rawUser(client.id)).tokenVersion, Number.MAX_SAFE_INTEGER);
    assert.equal((await send(root + '/' + client.id, { method: 'DELETE', token: adminToken })).status, 200);
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { active: true } })).status, 200);
    const before = await rawUser(client.id);
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { active: false, firstName: 'No guardar' } })).status, 409);
    assert.deepEqual(await rawUser(client.id), before);
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { phone: 'Permitido' } })).status, 200);
  });

  it('dos desactivaciones con la misma lectura inicial solo incrementan una vez', async () => {
    const original = UserModel.findById; let count = 0, release;
    const barrier = new Promise(resolve => { release = resolve; });
    mock.method(UserModel, 'findById', function(id, ...args) {
      const query = original.call(UserModel, id, ...args);
      if (sameId(id, client.id)) {
        const lean = query.lean.bind(query);
        query.lean = async (...options) => {
          const value = await lean(...options);
          if (count < 2) { ++count; if (count === 2) release(); await barrier; }
          return value;
        };
      }
      return query;
    });
    const results = await Promise.all([0, 1].map(() => send(root + '/' + client.id, { method: 'DELETE', token: adminToken })));
    assert.deepEqual(results.map(result => result.status), [200, 200]);
    assert.equal((await rawUser(client.id)).tokenVersion, 1); assert.equal((await rawUser(client.id)).active, false);
  });

  it('no vuelve a desactivar automáticamente si otra petición desactivó y reactivó', async () => {
    beforeTargetWrite(async () => {
      assert.equal((await send(root + '/' + client.id, { method: 'DELETE', token: adminToken })).status, 200);
      assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { active: true } })).status, 200);
    });
    assert.equal((await send(root + '/' + client.id, { method: 'DELETE', token: adminToken })).status, 409);
    assert.equal((await rawUser(client.id)).active, true); assert.equal((await rawUser(client.id)).tokenVersion, 1);
  });

  it('una reactivación atrasada no deshace una nueva desactivación', async () => {
    await send(root + '/' + client.id, { method: 'DELETE', token: adminToken });
    beforeTargetWrite(async () => {
      await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { active: true } });
      await send(root + '/' + client.id, { method: 'DELETE', token: adminToken });
    });
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { active: true } })).status, 409);
    assert.equal((await rawUser(client.id)).active, false); assert.equal((await rawUser(client.id)).tokenVersion, 2);
  });

  it('rechaza una edición observada antigua sin perder el cambio personal concurrente', async () => {
    beforeTargetWrite(async () => {
      assert.equal((await send('/api/auth/me', { method: 'PATCH', token: clientToken, body: { firstName: 'Cambio concurrente' } })).status, 200);
    });
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { firstName: 'No guardar', active: false } })).status, 409);
    const current = await rawUser(client.id); assert.equal(current.firstName, 'Cambio concurrente'); assert.equal(current.active, true); assert.equal(current.tokenVersion, 0);
  });

  it('no declara éxito de un PATCH mixto cuando otra desactivación no aplicó los datos personales', async () => {
    beforeTargetWrite(async () => { await send(root + '/' + client.id, { method: 'DELETE', token: adminToken }); });
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { firstName: 'No guardar', active: false } })).status, 409);
    const current = await rawUser(client.id); assert.equal(current.firstName, client.firstName); assert.equal(current.tokenVersion, 1);
  });

  for (const action of ['promoción', 'eliminación', 'versión inválida']) it('clasifica ' + action + ' entre lectura y escritura', async () => {
    beforeTargetWrite(async () => {
      const filter = { _id: new mongoose.Types.ObjectId(client.id) };
      if (action === 'promoción') await UserModel.collection.updateOne(filter, { $set: { role: 'ADMIN_ROLE' }, $inc: { tokenVersion: 1 } });
      else if (action === 'eliminación') await UserModel.collection.deleteOne(filter);
      else await UserModel.collection.updateOne(filter, { $unset: { tokenVersion: '' } });
    });
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { phone: 'No guardar' } })).status,
      action === 'promoción' ? 403 : action === 'eliminación' ? 404 : 409);
    assert.notEqual((await rawUser(client.id))?.phone, 'No guardar');
  });

  for (const action of ['revocar', 'desactivar', 'perder rol', 'eliminar']) it('segunda comprobación del administrador detecta ' + action, async () => {
    afterTargetRead(async () => {
      if (action === 'eliminar') await UserModel.deleteOne({ _id: admin.id });
      else await UserModel.updateOne({ _id: admin.id }, action === 'revocar' ? { $inc: { tokenVersion: 1 } } :
        { $set: action === 'desactivar' ? { active: false } : { role: 'CLIENT_ROLE' } });
    });
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { phone: 'No guardar' } })).status, action === 'perder rol' ? 403 : 401);
    assert.equal((await rawUser(client.id)).phone, client.phone);
  });

  it('no escribe sin contexto autenticado al invocar directamente el controlador', async () => {
    const before = await rawUser(client.id);
    for (const operation of [updateUser, deactivateUser]) {
      const response = contextResponse();
      await operation({ params: { id: client.id }, query: {}, body: operation === updateUser ? { phone: 'No guardar' } : undefined }, response);
      assert.equal(response.statusCode, 401); assert.deepEqual(await rawUser(client.id), before);
    }
  });

  for (const stage of ['primera lectura', 'última lectura']) it('Login no deja utilizable un token previo a desactivar: ' + stage, async () => {
    const original = UserModel.findOne; let used = false;
    mock.method(UserModel, 'findOne', function(filter, ...args) {
      const query = original.call(UserModel, filter, ...args);
      if (filter.email === client.email && (stage === 'primera lectura' ? !filter.passwordHash : !!filter.passwordHash)) {
        const lean = query.lean.bind(query);
        query.lean = async (...options) => {
          const value = await lean(...options);
          if (!used) { used = true; assert.equal((await send(root + '/' + client.id, { method: 'DELETE', token: adminToken })).status, 200); }
          return value;
        };
      }
      return query;
    });
    const login = await send('/api/auth/login', { method: 'POST', body: { email: client.email, password } });
    assert.equal(used, true); assert.equal(login.status, stage === 'primera lectura' ? 401 : 200);
    if (login.status === 200) assert.equal((await send('/api/auth/me', { token: login.data.token })).status, 401);
  });

  for (const kind of ['email', 'password']) it('un cambio de ' + kind + ' entre lectura y desactivación produce conflicto sin cambios parciales', async () => {
    beforeTargetWrite(async () => {
      const body = kind === 'email' ? { currentPassword: password, newEmail: 'nuevo@example.com' } :
        { currentPassword: password, newPassword: 'Nueva-clave-123', confirmPassword: 'Nueva-clave-123' };
      assert.equal((await send('/api/auth/me/' + kind, { method: 'PATCH', token: clientToken, body })).status, 200);
    });
    assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, body: { firstName: 'No guardar', active: false } })).status, 409);
    const current = await rawUser(client.id); assert.equal(current.active, true); assert.equal(current.tokenVersion, 1); assert.equal(current.firstName, client.firstName);
  });

  it('el cambio de credenciales pendiente falla si la desactivación revoca su versión antes de escribir', async () => {
    const original = UserModel.findOneAndUpdate; let used = false;
    mock.method(UserModel, 'findOneAndUpdate', function(filter, ...args) {
      const query = original.call(UserModel, filter, ...args);
      if (sameId(filter._id, client.id) && filter.passwordHash) {
        const exec = query.exec.bind(query);
        query.exec = async (...options) => {
          if (!used) { used = true; await send(root + '/' + client.id, { method: 'DELETE', token: adminToken }); }
          return exec(...options);
        };
      }
      return query;
    });
    const result = await send('/api/auth/me/email', { method: 'PATCH', token: clientToken, body: { currentPassword: password, newEmail: 'no-guardar@example.com' } });
    assert.equal(result.status, 401); assert.equal(used, true);
    const current = await rawUser(client.id); assert.equal(current.email, client.email); assert.equal(current.active, false); assert.equal(current.tokenVersion, 1);
  });

  it('conserva JSON 400, tamaño 413, CORS y Health sin exponer datos internos', async () => {
    const before = await rawUser(client.id);
    for (const [raw, status] of [['{', 400], [JSON.stringify({ firstName: 'a'.repeat(120000) }), 413]]) {
      assert.equal((await send(root + '/' + client.id, { method: 'PATCH', token: adminToken, raw })).status, status);
    }
    assert.deepEqual(await rawUser(client.id), before);
    const options = await fetch(baseUrl + root, { method: 'OPTIONS', headers: { Origin: 'http://localhost:4200',
      'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'Authorization,Content-Type' } });
    assert.equal(options.status, 204); assert.equal(options.headers.get('access-control-allow-origin'), 'http://localhost:4200');
    assert.ok(options.headers.get('access-control-allow-methods').includes('PATCH'));
    assert.equal((await send('/api/health')).status, 200);
  });

  for (const [method, kind, status] of [['find', 'interno', 500], ['find', 'red', 503], ['findOneAndUpdate', 'interno', 500],
    ['findOneAndUpdate', 'red', 503], ['findOneAndUpdate', 'validación', 400]]) {
    it('clasifica error simulado ' + method + '/' + kind + ' sin cambios parciales', async () => {
      const before = await rawUser(client.id);
      const error = kind === 'red' ? new mongoose.mongo.MongoNetworkError('private-user-error') :
        kind === 'validación' ? new mongoose.Error.ValidationError() : new Error('private-user-error');
      mock.method(UserModel, method, () => { throw error; });
      assert.equal((await send(method === 'find' ? root : root + '/' + client.id, { token: adminToken,
        ...(method === 'find' ? {} : { method: 'PATCH', body: { phone: 'No guardar' } }) })).status, status);
      assert.deepEqual(await rawUser(client.id), before);
    });
  }

  it('una desconexión real devuelve 503 y permite recuperarse', async () => {
    await mongoose.disconnect();
    try { assert.equal((await send(root, { token: adminToken })).status, 503); }
    finally { await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 }); }
    assert.equal((await send(root, { token: adminToken })).status, 200);
    assert.equal(await UserModel.countDocuments(), 3);
  });
});
