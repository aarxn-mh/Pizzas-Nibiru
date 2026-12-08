import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { randomUUID, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import * as argon2 from 'argon2';
import { Server } from '../dist/models/server.js';
import { UserModel } from '../dist/models/user.model.js';

// Nunca usar .env ni una base de negocio. Crear una base nueva en cada ejecución.
const uri = process.env.TEST_MONGODB_URI;
if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/pizzas_nibiru_register_test_[a-f0-9]+$/.test(uri)) {
  throw new Error('Define TEST_MONGODB_URI con una base local nueva llamada pizzas_nibiru_register_test_<identificador hexadecimal>.');
}
process.env.JWT_SECRET = randomBytes(32).toString('base64');
process.env.JWT_ISSUER = 'nibiru-register-tests';
process.env.JWT_AUDIENCE = 'nibiru-api-tests';
process.env.JWT_TTL_SECONDS = '1800';
let httpServer;
let baseUrl;
const demoPassword = '  Demo Nibiru 🔭  ';
const payload = (changes = {}) => ({
  firstName: 'Ana', lastName: 'Pérez', email: `${randomUUID()}@example.com`, phone: '+52 444 123 4567',
  password: demoPassword, confirmPassword: demoPassword, ...changes,
});

async function send(body, options = {}) {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), ...options,
  });
  const data = await response.json();
  assert.deepEqual(Object.keys(data).sort(), ['msg', 'ok']);
  assert.equal(typeof data.msg, 'string');
  assert.ok(!data.msg.includes(demoPassword) && !data.msg.includes('$argon2') && !data.msg.includes('private-test-error'));
  return { status: response.status, data };
}

describe('Registro de clientes con MongoDB real aislado', { concurrency: false }, () => {
  before(async () => {
    // Comprobar que la base está vacía antes de permitir cualquier escritura.
    // El driver directo no activa la creación automática de modelos de Mongoose.
    const inspection = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try {
      await inspection.connect();
      const collections = await inspection.db().listCollections().toArray();
      assert.equal(collections.length, 0, 'La base de pruebas debe ser nueva y estar vacía.');
    } finally { await inspection.close(); }
    const probe = createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    process.env.PORT = String(port);
    process.env.CORS_ORIGIN = 'http://localhost:4200';
    process.env.MONGODB_URI = uri;
    httpServer = await new Server().start();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    mock.restoreAll();
    if (httpServer) await new Promise(resolve => httpServer.close(resolve));
    await mongoose.disconnect();
    // No borrar bases: conservar los datos de demostración para su inspección.
  });

  it('registra, normaliza, asigna campos administrativos y conserva únicamente el hash', async () => {
    const email = `${randomUUID()}@example.com`;
    const result = await send(payload({ email: `  ${email.toUpperCase()}  `, firstName: ' Ana ', lastName: ' Pérez ', phone: ' 123 ' }));
    assert.equal(result.status, 201);
    assert.deepEqual(result.data, { ok: true, msg: 'Cliente registrado correctamente' });
    const publicUser = await UserModel.findOne({ email });
    assert.equal(publicUser.passwordHash, undefined);
    assert.equal(publicUser.tokenVersion, undefined);
    const raw = await UserModel.collection.findOne({ email });
    assert.equal(raw.firstName, 'Ana');
    assert.equal(raw.lastName, 'Pérez');
    assert.equal(raw.phone, '123');
    assert.equal(raw.role, 'CLIENT_ROLE');
    assert.equal(raw.active, true);
    assert.equal(raw.tokenVersion, 0);
    assert.equal(Object.hasOwn(raw, 'tokenVersion'), true);
    assert.equal(Object.hasOwn(raw, 'createdAt'), false);
    assert.ok(!Object.hasOwn(raw, 'password') && !Object.hasOwn(raw, 'confirmPassword'));
    assert.ok(raw.passwordHash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$'));
    assert.equal(await argon2.verify(raw.passwordHash, demoPassword), true);
    assert.equal(await argon2.verify(raw.passwordHash, demoPassword.trim()), false);
    assert.equal(await argon2.verify(raw.passwordHash, 'Contraseña incorrecta de prueba'), false);
    const selected = await UserModel.findOne({ email }).select('+passwordHash +tokenVersion');
    assert.equal(typeof selected.passwordHash, 'string');
    assert.ok(!Object.hasOwn(selected.toJSON(), 'passwordHash'));
    assert.ok(!Object.hasOwn(selected.toObject(), 'passwordHash'));
    assert.equal(selected.tokenVersion, 0);
    assert.ok(!Object.hasOwn(selected.toJSON(), 'tokenVersion'));
    assert.ok(!Object.hasOwn(selected.toObject(), 'tokenVersion'));
    assert.ok(!JSON.stringify(selected).includes('$argon2id$'));
  });

  it('crea realmente el índice único de email', async () => {
    const indexes = await UserModel.collection.indexes();
    assert.ok(indexes.some(index => index.key.email === 1 && index.unique === true));
  });

  it('mantiene required y los valores administrativos predeterminados en el esquema', async () => {
    const user = new UserModel({ firstName: '   ', role: 'ROL_NO_PERMITIDO' });
    assert.equal(user.active, true);
    assert.equal(Object.hasOwn(user.toObject(), 'createdAt'), false);
    await assert.rejects(user.validate(), error => {
      assert.ok(error instanceof mongoose.Error.ValidationError);
      for (const field of ['firstName', 'lastName', 'email', 'phone', 'passwordHash', 'role']) {
        assert.ok(error.errors[field]);
      }
      return true;
    });
    assert.equal(new UserModel().role, 'CLIENT_ROLE');
  });

  it('conserva la configuración manual del puerto sin restaurar restricciones anteriores', () => {
    const previous = process.env.PORT;
    try {
      process.env.PORT = '3000';
      assert.doesNotThrow(() => new Server());
      assert.equal(process.env.PORT, '3000');
    } finally {
      process.env.PORT = previous;
    }
  });

  for (const field of ['firstName', 'lastName', 'email', 'phone', 'password', 'confirmPassword']) {
    it(`rechaza ${field} ausente y de tipo incorrecto`, async () => {
      const missing = payload();
      delete missing[field];
      assert.equal((await send(missing)).status, 400);
      for (const value of [null, 42, true, {}, []]) {
        assert.equal((await send(payload({ [field]: value }))).status, 400);
      }
    });
  }

  it('rechaza cuerpos incorrectos, vacíos, JSON mal formado y cuerpos demasiado grandes', async () => {
    const count = await UserModel.countDocuments();
    for (const body of [null, [], {}, 'texto']) assert.equal((await send(body)).status, 400);
    assert.equal((await send(undefined)).status, 400);
    assert.equal((await send({}, { body: '{"email":' })).status, 400);
    assert.equal((await send({}, { body: JSON.stringify({ firstName: 'x'.repeat(110000) }) })).status, 413);
    assert.equal(await UserModel.countDocuments(), count);
  });

  it('rechaza datos personales vacíos, correos inválidos y operadores de consulta', async () => {
    for (const field of ['firstName', 'lastName', 'email', 'phone']) {
      assert.equal((await send(payload({ [field]: '   ' }))).status, 400);
    }
    for (const email of ['sin-arroba', 'a@@example.com', 'a b@example.com', 'a@']) {
      assert.equal((await send(payload({ email }))).status, 400);
    }
    assert.equal((await send(payload({ email: { $ne: null } }))).status, 400);
  });

  it('comprueba coincidencia y límites de 8–20 puntos de código Unicode sin truncar', async () => {
    assert.equal((await send(payload({ confirmPassword: 'Otra frase de demostración' }))).status, 400);
    for (const password of ['', 'x'.repeat(7), 'x'.repeat(21), '🔭'.repeat(7), '🔭'.repeat(21)]) {
      assert.equal((await send(payload({ password, confirmPassword: password }))).status, 400);
    }
    for (const password of ['x'.repeat(8), '🔭'.repeat(8), '🔭'.repeat(20)]) {
      const data = payload({ password, confirmPassword: password });
      assert.equal((await send(data)).status, 201);
      const user = await UserModel.findOne({ email: data.email }).select('+passwordHash +tokenVersion');
      assert.equal(await argon2.verify(user.passwordHash, password), true);
    }
  });

  for (const field of ['role', 'active', 'createdAt', '_id', 'passwordHash', 'username', 'tokenVersion']) {
    it(`rechaza el campo adicional ${field} sin persistirlo`, async () => {
      const data = payload({ [field]: field === 'role' ? 'ADMIN_ROLE' : 'no permitido' });
      assert.equal((await send(data)).status, 400);
      assert.equal(await UserModel.countDocuments({ email: data.email }), 0);
    });
  }

  it('devuelve 409 con correo repetido, también tras normalizarlo', async () => {
    const data = payload();
    assert.equal((await send(data)).status, 201);
    assert.equal((await send(payload({ email: ` ${data.email.toUpperCase()} ` }))).status, 409);
    assert.equal(await UserModel.countDocuments({ email: data.email }), 1);
  });

  it('permite solo un registro entre dos solicitudes simultáneas', async () => {
    const data = payload();
    const responses = await Promise.all([send(data), send(data)]);
    assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
    assert.equal(await UserModel.countDocuments({ email: data.email }), 1);
  });

  it('traduce E11000 real a 409 aunque findOne no detecte el duplicado', async () => {
    const data = payload();
    assert.equal((await send(data)).status, 201);
    const find = mock.method(UserModel, 'findOne', async () => null);
    try {
      assert.equal((await send(data)).status, 409);
    } finally {
      find.mock.restore();
    }
  });

  it('responde 500 sin filtrar detalles ante un error inesperado', async () => {
    const find = mock.method(UserModel, 'findOne', () => { throw new Error('private-test-error'); });
    try {
      const result = await send(payload());
      assert.equal(result.status, 500);
      assert.equal(result.data.ok, false);
    } finally {
      find.mock.restore();
    }
  });

  it('conserva health, CORS y comprueba la nueva ruta de login', async () => {
    const response = await fetch(`${baseUrl}/api/health`, { headers: { Origin: 'http://localhost:4200' } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, service: 'pizzas-nibiru-api', database: 'conectada' });
    assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:4200');
    assert.equal((await fetch(`${baseUrl}/api/auth/login`, { method: 'POST' })).status, 400);
  });
});
