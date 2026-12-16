import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { request } from 'node:http';

const root = fileURLToPath(new URL('../', import.meta.url));
const php = process.env.PHP_BIN || 'php';
const drivers = spawnSync(php, ['-r', 'echo json_encode(PDO::getAvailableDrivers());'], { encoding: 'utf8' });
if (drivers.error) throw drivers.error;
assert.equal(drivers.status, 0, drivers.stderr);
const phpOptions = process.env.TEST_DATABASE_URL && !JSON.parse(drivers.stdout).includes('pgsql')
  ? ['-d', 'extension=pdo_pgsql'] : [];
const temp = await mkdtemp(join(tmpdir(), 'caixa-test-'));
const envBase = { ...process.env, APP_ENV: 'test', RENDER: '', DATABASE_URL: '', APP_TIMEZONE: 'America/Sao_Paulo' };
let server;

function http(url, options = {}) {
  return new Promise((resolve, reject) => {
    if (options.body !== undefined) {
      options.headers = { ...options.headers, 'Content-Length': Buffer.byteLength(options.body) };
    }
    const req = request(url, { ...options, agent: false }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, json: async () => JSON.parse(text) }));
    });
    req.on('error', error => reject(new Error(`${options.method || 'GET'} ${url}: ${error.message}`)));
    req.end(options.body);
  });
}

function cli(code, env, args = []) {
  const result = spawnSync(php, [...phpOptions, ...(code ? ['-r', code] : args)],
    { cwd: root, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}
function run(code, env) {
  const r = cli(code, env);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return r.stdout.trim();
}
function sql(query, env) {
  // O texto é passado como literal PHP via base64, sem shell.
  return run(`require 'database.php'; $db=conectarBanco(); $db->exec(base64_decode('${Buffer.from(query).toString('base64')}'));`, env);
}
async function stop() {
  if (server && server.exitCode === null) {
    const exited = new Promise(r => server.once('exit', r));
    server.kill();
    await exited;
  }
  server = undefined;
}
async function start(env) {
  const listener = createServer();
  await new Promise(r => listener.listen(0, '127.0.0.1', r));
  const port = listener.address().port;
  await new Promise(r => listener.close(r));
  let logs = '';
  server = spawn(php, [...phpOptions, '-S', `127.0.0.1:${port}`, '-t', root],
    { env, cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
  server.stderr.on('data', chunk => { logs += chunk; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { await http(base); return base; } catch {}
    if (server.exitCode !== null) throw new Error(logs);
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('O servidor PHP não iniciou: ' + logs);
}

async function suite(label, env, pg = false) {
  if (pg) {
    assert.equal(run("require 'database.php'; $db=conectarBanco(); echo $db->query(\"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public'\")->fetchColumn();", env), '0',
      'TEST_DATABASE_URL precisa apontar para um banco vazio e exclusivo de testes.');
    const fixture = { ...envBase, SQLITE_PATH: join(temp, 'legacy.db') };
    run("require 'database.php'; criarTabelas(conectarBanco(), false);", fixture);
    sql("INSERT INTO produtos (id,nome,preco,categoria,ativo) VALUES (40,'Água antiga',3,'Bebidas',1),(70,'Inativo',1,'Outros',0); INSERT INTO vendas (id,total,pagamento,observacao,criado_em) VALUES (90,6,'Pix','Legado','2001-01-01 02:00:00'); INSERT INTO venda_itens (id,venda_id,produto_nome,preco_unitario,quantidade) VALUES (100,90,'Água antiga',3,2)", fixture);
    const original = await readFile(fixture.SQLITE_PATH);
    const imported = cli(null, env, ['scripts/importar-sqlite.php', fixture.SQLITE_PATH]);
    assert.equal(imported.status, 0, imported.stderr);
    assert.match(imported.stdout, /"produtos":2,"vendas":1,"venda_itens":1/);
    assert.deepEqual(await readFile(fixture.SQLITE_PATH), original);
    const repeated = cli(null, env, ['scripts/importar-sqlite.php', fixture.SQLITE_PATH]);
    assert.equal(repeated.status, 1);
    assert.match(repeated.stderr, /destino precisa estar vazio/);
  }
  for (let i = 0; i < 2; i++) {
    assert.equal(cli(null, env, ['scripts/setup.php']).status, 0);
  }
  let base = await start(env);
  async function api(route, method = 'GET', body, expected = 200) {
    const r = await http(`${base}/api.php?rota=${route}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json();
    assert.equal(r.status, expected, JSON.stringify(data));
    return data;
  }
  const before = await api('produtos');
  assert.equal(before.length, pg ? 1 : 8, 'Inicialização não deve duplicar produtos ou reativar inativos.');
  assert.equal((await http(`${base}/health.php`)).status, 200);
  await api('inexistente', 'GET', undefined, 404);
  await api('relatorio', 'DELETE', {}, 405);
  await api('produtos', 'POST', { nome: 'Inválido', preco: -1, categoria: 'Outros' }, 400);
  const malformed = await http(`${base}/api.php?rota=produtos`, { method: 'POST', body: '{' });
  assert.equal(malformed.status, 400);
  const product = await api('produtos', 'POST', { nome: "Pão d'água", preco: 2.35, categoria: 'Comidas' });
  assert.ok(Number.isInteger(product.id) && product.id > (pg ? 70 : 8));
  await api('produtos', 'PUT', { id: product.id, nome: 'Pão editado', preco: 2.55, categoria: 'Comidas' });
  assert.equal(Number((await api('produtos')).find(p => p.id == product.id).preco), 2.55);
  const sale = await api('vendas', 'POST', { pagamento: 'Pix', observacao: 'Teste', itens: [
    { produto_nome: 'Pão editado', preco_unitario: 2.55, quantidade: 3 },
    { produto_nome: 'Água', preco_unitario: 3, quantidade: 2 },
  ] });
  assert.equal(sale.total, 13.65);
  assert.ok(sale.id > (pg ? 90 : 0));
  await api('vendas', 'POST', { pagamento: 'Pix', itens: [{ produto_nome: 'X', preco_unitario: 2, quantidade: -1 }] }, 400);
  for (const filter of ['hoje', 'semana', 'mes', 'tudo']) {
    const result = await api(`vendas&filtro=${filter}`);
    assert.ok(result.vendas.some(v => v.id == sale.id && v.itens.length === 2));
  }
  let today = await api('vendas&filtro=hoje');
  assert.equal(Number(today.resumo.total), 13.65);
  assert.equal(Number(today.resumo.quantidade), 1);
  const report = await api('relatorio');
  assert.equal(Number(report.por_pagamento[0].total), 13.65);
  assert.equal(Number(report.mais_vendidos[0].qtd_vendida), 3);

  // Meia-noite de São Paulo é 03:00 UTC. Confere limites e o alias da consulta de resumo.
  const [startUtc, endUtc] = JSON.parse(run("require 'database.php'; echo json_encode(periodoVendas('hoje')[1]);", env));
  sql(`INSERT INTO vendas (total,pagamento,criado_em) VALUES (10,'Dinheiro','${startUtc}'::timestamp - INTERVAL '1 second'),(20,'Dinheiro','${startUtc}'),(30,'Dinheiro','${endUtc}')`.replaceAll(/'([^']+)'::timestamp - INTERVAL '1 second'/g,
    pg ? "$&" : "datetime('$1', '-1 second')"), env);
  today = await api('vendas&filtro=hoje');
  assert.equal(Number(today.resumo.total), 33.65);
  assert.equal(Number(today.resumo.quantidade), 2);
  assert.match(today.vendas.find(v => Number(v.total) === 20).criado_em, /00:00$/);
  await stop();
  base = await start(env);
  assert.ok((await api('vendas&filtro=tudo')).vendas.some(v => v.id == sale.id));
  await api('vendas', 'DELETE', { id: sale.id });
  assert.ok(!(await api('vendas&filtro=tudo')).vendas.some(v => v.id == sale.id));
  await api('vendas', 'DELETE', { tudo: true });
  assert.equal((await api('vendas&filtro=tudo')).vendas.length, 0);
  assert.equal(Number((await api('vendas&filtro=tudo')).resumo.total), 0);
  await api('produtos', 'DELETE', { id: product.id });
  assert.equal((await api('produtos')).length, before.length);
  await stop();
  console.log(`${label}: produtos, vendas, filtros, relatório, exclusão e persistência OK${pg ? '; importação e sequências OK' : ''}.`);
}

try {
  await suite('SQLite', { ...envBase, SQLITE_PATH: join(temp, 'test.db') });
  if (process.env.TEST_DATABASE_URL) {
    await suite('PostgreSQL', { ...envBase, DATABASE_URL: process.env.TEST_DATABASE_URL }, true);
  }
  const prod = cli("require 'database.php'; conectarBanco();", { ...envBase, APP_ENV: 'production' });
  assert.notEqual(prod.status, 0, 'Produção deve recusar SQLite sem DATABASE_URL.');
  console.log('Proteção contra SQLite temporário em produção OK.');
} finally {
  await stop();
  await rm(temp, { recursive: true, force: true });
}
