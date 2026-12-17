import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), "caixa-ui-"));
const php = process.env.PHP_BIN || "php";
const env = {
  ...process.env,
  APP_ENV: "test",
  RENDER: "",
  DATABASE_URL: "",
  SQLITE_PATH: join(artifacts, "teste.db"),
};
const init = spawnSync(
  php,
  ["-r", "require 'database.php'; criarTabelas(conectarBanco(),false);"],
  { cwd: root, env, encoding: "utf8" },
);
assert.equal(init.status, 0, init.stderr);
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
let serverLogs = "";
const server = spawn(php, ["-S", "127.0.0.1:" + port, "-t", root], {
  cwd: root,
  env,
  stdio: ["ignore", "ignore", "pipe"],
});
server.stderr.on("data", (b) => (serverLogs += b));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
      : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const base = "http://127.0.0.1:" + port;
  await page.goto(base, { waitUntil: "networkidle" });
  await page.getByText("Seu primeiro produto começa aqui").waitFor();
  const checkOverflow = async () =>
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
      "Rolagem horizontal indevida",
    );
  await checkOverflow();
  await page.screenshot({ path: join(artifacts, "01-vazio-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await checkOverflow();
  await page.getByRole("button", { name: "Cadastrar primeiro produto", exact: true }).click();
  assert.equal(
    await page.locator("#np-nome").evaluate((el) => el === document.activeElement),
    true,
  );
  async function addProduct(nome, preco, categoria) {
    await page.locator("#np-nome").fill(nome);
    await page.locator("#np-preco").fill(preco);
    await page.locator("#np-cat").selectOption(categoria);
    await page.getByRole("button", { name: "Adicionar produto", exact: true }).click();
    await page.locator(".inventory-name").filter({ hasText: nome }).waitFor();
  }
  await addProduct("Pão d'água", "12,50", "Comidas");
  await addProduct("Água mineral", "3,00", "Bebidas");
  const fixtures = [
    ["Coca-Cola 350 ml", 6, "Bebidas"],
    ["Suco de laranja", 7, "Bebidas"],
    ["Cerveja 600 ml", 12, "Bebidas"],
    ["X-Burguer", 18, "Comidas"],
    ["Coxinha", 6, "Comidas"],
    ["Pastel", 7, "Comidas"],
  ];
  for (const [nome, preco, categoria] of fixtures) {
    const r = await page.request.post(base + "/api.php?rota=produtos", {
      data: { nome, preco, categoria },
    });
    assert.equal(r.status(), 200);
  }
  await page.reload({ waitUntil: "networkidle" });
  await page.locator(".product").first().waitFor();
  assert.equal(await page.locator(".product").count(), 8);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator("#busca-produto").fill("pao d");
  assert.equal(await page.locator(".product").count(), 1);
  await page.locator(".product").click();
  await page.locator(".product").click();
  assert.match(await page.locator("#total-val").textContent(), /25,00/);
  await page
    .getByRole("button", { name: "Aumentar quantidade de Pão d'água", exact: true })
    .click();
  assert.match(await page.locator("#total-val").textContent(), /37,50/);
  await page
    .getByRole("button", { name: "Diminuir quantidade de Pão d'água", exact: true })
    .click();
  await page.locator("#busca-produto").fill("");
  await page.locator('[data-category="Bebidas"]').click();
  assert.equal(await page.locator(".product").count(), 4);
  await page.getByRole("button", { name: /Adicionar Água mineral ao pedido/ }).click();
  assert.match(await page.locator("#total-val").textContent(), /28,00/);
  await page.getByRole("button", { name: "Remover Água mineral do pedido", exact: true }).click();
  await page.locator('[data-category="Todas"]').click();
  await page.screenshot({ path: join(artifacts, "02-venda-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await checkOverflow();
  assert.equal(await page.locator("#mobile-order").isVisible(), true);
  await page.screenshot({ path: join(artifacts, "03-venda-celular.png"), fullPage: true });
  await page.getByRole("button", { name: "Ver pedido", exact: true }).click();
  await page.getByRole("button", { name: "Finalizar venda", exact: true }).click();
  await page.locator("#modal-pag[open]").waitFor();
  await checkOverflow();
  assert.equal(await page.locator("#btn-confirmar").isDisabled(), true);
  await page.getByRole("button", { name: "Pix", exact: true }).click();
  await page.screenshot({ path: join(artifacts, "04-pagamento-celular.png"), fullPage: false });
  let salePosts = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("rota=vendas")) salePosts++;
  });
  const saleResponse = page.waitForResponse(
    (r) => r.url().includes("rota=vendas") && r.request().method() === "POST",
  );
  await page.evaluate(() => {
    document.querySelector("#btn-confirmar").click();
    document.querySelector("#btn-confirmar").click();
  });
  assert.equal((await saleResponse).status(), 200);
  await page.locator("#modal-pag").waitFor({ state: "hidden" });
  assert.equal(salePosts, 1, "Uma confirmação deve registrar somente uma venda.");
  assert.match(await page.locator("#total-val").textContent(), /0,00/);
  await page.getByRole("button", { name: "Vendas", exact: true }).click();
  await page.locator(".sale-row").waitFor();
  assert.match(await page.locator(".sale-value").textContent(), /25,00/);
  assert.match(await page.locator(".sale-description").textContent(), /2 × Pão d'água/);
  await checkOverflow();
  await page.screenshot({ path: join(artifacts, "05-vendas-celular.png"), fullPage: true });
  await page.getByRole("button", { name: "Resumo", exact: true }).click();
  await page.getByRole("heading", { name: "Recebido por pagamento", exact: true }).waitFor();
  await checkOverflow();
  assert.match(
    await page.locator("#relatorio-content .metric-value").first().textContent(),
    /25,00/,
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: join(artifacts, "06-resumo-desktop.png"), fullPage: true });
  await page.getByRole("button", { name: "Produtos", exact: true }).click();
  await page.getByRole("button", { name: "Editar Pão d'água", exact: true }).click();
  await page.locator("#edit-preco").fill("14,50");
  await page.setViewportSize({ width: 390, height: 844 });
  await checkOverflow();
  await page.screenshot({ path: join(artifacts, "07-editar-celular.png"), fullPage: false });
  await page.getByRole("button", { name: "Salvar alterações", exact: true }).click();
  await page.locator("#modal-edit").waitFor({ state: "hidden" });
  await page
    .locator(".inventory-row")
    .filter({ hasText: "Pão d'água" })
    .filter({ hasText: "14,50" })
    .waitFor();
  await page.setViewportSize({ width: 320, height: 768 });
  await page.screenshot({ path: join(artifacts, "09-320.png"), fullPage: false });
  await checkOverflow();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: join(artifacts, "08-produtos-desktop.png"), fullPage: true });
  await page.getByRole("button", { name: "Nova venda", exact: true }).click();
  await page.getByRole("button", { name: /Adicionar Pão d'água ao pedido/ }).click();
  await page.getByRole("button", { name: "Limpar pedido", exact: true }).click();
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  assert.match(await page.locator("#total-val").textContent(), /14,50/);
  await page.getByRole("button", { name: "Finalizar venda", exact: true }).click();
  await page.getByRole("button", { name: "Dinheiro", exact: true }).click();
  await page.route("**/api.php?rota=vendas", async (route) => {
    if (route.request().method() === "POST")
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ erro: "Não foi possível salvar. Tente novamente." }),
      });
    else await route.continue();
  });
  await page.getByRole("button", { name: "Registrar venda", exact: true }).click();
  await page.locator("#payment-error:not([hidden])").waitFor();
  assert.match(await page.locator("#total-val").textContent(), /14,50/);
  await page.getByRole("button", { name: "Voltar ao pedido", exact: true }).last().click();
  await page.unroute("**/api.php?rota=vendas");
  await page.getByRole("button", { name: "Vendas", exact: true }).click();
  await page.locator(".sale-row").waitFor();
  await page.getByText("Mais opções", { exact: true }).click();
  await page.getByRole("button", { name: "Excluir esta venda", exact: true }).click();
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  assert.equal(await page.locator(".sale-row").count(), 1);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const screen of ["caixa", "produtos", "vendas", "relatorio"]) {
      await page.locator("[data-screen=" + screen + "]").click();
      await checkOverflow();
    }
  }
  assert.deepEqual(errors, [], "Erros JavaScript no navegador");
  console.log(
    "Interface OK: primeiro cadastro, preço com vírgula, nome com apóstrofo, busca, categorias, quantidades, venda sem duplicação, histórico, resumo, edição, erro recuperável e cancelamento de exclusão.",
  );
  console.log("Sem rolagem horizontal em 320, 390, 768 e 1440 pixels.");
  console.log("Capturas: " + artifacts);
} catch (error) {
  console.error(serverLogs.slice(-3000));
  throw error;
} finally {
  if (browser) await browser.close();
  if (server.exitCode === null) {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill();
    await exited;
  }
}
