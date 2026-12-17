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
  await page.getByRole("button", { name: "Cadastrar bebida", exact: true }).waitFor();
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
  await page.getByRole("button", { name: "Cadastrar bebida", exact: true }).click();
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
  await addProduct("Pão d'água", "12,50", "Outros");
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
  assert.equal(await page.locator('[data-catalog="Bebidas"] .product').count(), 4);
  assert.equal(await page.locator('[data-catalog="Comidas"] .product').count(), 3);
  assert.equal(await page.locator('[data-catalog="Outros"] .product').count(), 1);
  const left = await page.locator('[data-catalog="Bebidas"]').boundingBox();
  const right = await page.locator('[data-catalog="Comidas"]').boundingBox();
  assert.ok(left.x + left.width <= right.x, "Bebidas devem ficar à esquerda das comidas.");
  await page.getByRole("button", { name: /Adicionar Água mineral ao pedido/ }).click();
  assert.match(await page.locator("#total-val").textContent(), /28,00/);
  await page.getByRole("button", { name: "Remover Água mineral do pedido", exact: true }).click();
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

  // Cada porção tem seu próprio peso; bebidas continuam por unidade.
  await page.getByRole("button", { name: "Nova venda", exact: true }).click();
  await page.getByRole("button", { name: "Limpar pedido", exact: true }).click();
  await page.locator("#confirmar-sim").click();
  await page.getByRole("button", { name: "Produtos", exact: true }).click();
  await addProduct("Comida por quilo", "50,00", "Comidas");
  await page.getByRole("button", { name: "Editar Comida por quilo", exact: true }).click();
  assert.match(await page.locator("#edit-preco-label").textContent(), /quilo/);
  await page.locator('#modal-edit [data-close="modal-edit"]').last().click();
  await page.getByRole("button", { name: "Nova venda", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const foodCard = page.locator(".product-weighed").filter({ hasText: "Comida por quilo" });
  const inlineWeight = foodCard.locator("[data-inline-weight]");
  const inlineAdd = foodCard.locator("[data-add-food]");
  assert.equal(await inlineAdd.isDisabled(), true);
  await inlineWeight.fill("0");
  assert.equal(await inlineAdd.isDisabled(), true);
  await inlineWeight.fill("350");
  assert.match(await foodCard.locator("[data-inline-total]").textContent(), /17,50/);
  assert.match(await page.locator("#total-val").textContent(), /0,00/);
  await page.locator("#busca-produto").fill("pao d");
  await page.locator("#busca-produto").fill("");
  assert.equal(await inlineWeight.inputValue(), "350", "A busca não deve apagar o peso digitado.");
  await page.screenshot({ path: join(artifacts, "10-peso-celular.png"), fullPage: true });
  await checkOverflow();
  await inlineAdd.click();
  assert.equal(await page.locator("#modal-peso").isVisible(), false);
  assert.equal(await inlineWeight.inputValue(), "");
  assert.match(await page.locator("#total-val").textContent(), /17,50/);
  await page.getByRole("button", { name: "Alterar peso de Comida por quilo", exact: true }).click();
  await page.locator("#peso-gramas").fill("500");
  await page.locator("#btn-adicionar-peso").click();
  assert.match(await page.locator("#total-val").textContent(), /25,00/);
  await inlineWeight.fill("350");
  await inlineAdd.click();
  await page.getByRole("button", { name: /Adicionar Água mineral ao pedido/ }).click();
  await page.getByRole("button", { name: /Adicionar Água mineral ao pedido/ }).click();
  assert.match(await page.locator("#total-val").textContent(), /48,50/);
  assert.equal(await page.locator(".order-item").count(), 3);
  await inlineWeight.fill("750");
  assert.match(await page.locator("#total-val").textContent(), /48,50/);
  await page.getByRole("button", { name: "Finalizar venda", exact: true }).click();
  await page.getByRole("button", { name: "Pix", exact: true }).click();
  await page.locator("#btn-confirmar").click();
  await page.locator("#modal-pag").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Vendas", exact: true }).click();
  const porcoes = page.locator(".sale-row").filter({ hasText: "48,50" });
  await porcoes.waitFor();
  assert.match(
    await porcoes.locator(".sale-description").textContent(),
    /500 g de Comida por quilo/,
  );
  assert.match(
    await porcoes.locator(".sale-description").textContent(),
    /350 g de Comida por quilo/,
  );
  await page.getByRole("button", { name: "Resumo", exact: true }).click();
  await page.getByText("850 g vendidos", { exact: true }).waitFor();

  // A importação é pré-visualizada e pode ser repetida sem criar duplicatas.
  await page.getByRole("button", { name: "Produtos", exact: true }).click();
  await page.locator(".inventory-row").first().waitFor();
  const beforeImport = await page.locator(".inventory-row").count();
  const jsonFile = {
    Comidas: [{ nome: "Comida por quilo", preco: 60 }],
    Bebidas: [{ nome: "Suco importado", preco: "4,50" }],
    Outros: [{ nome: "Embalagem importada", preco: 1 }],
  };
  const chooseJson = async (data) =>
    page.locator("#arquivo-produtos").setInputFiles({
      name: "meus-produtos.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
  await chooseJson({ Comidas: [] });
  await page.locator("#import-file-error:not([hidden])").waitFor();
  assert.equal(await page.locator(".inventory-row").count(), beforeImport);
  await chooseJson(jsonFile);
  await page.locator("#modal-importar[open]").waitFor();
  await page.screenshot({ path: join(artifacts, "11-importacao-json.png"), fullPage: false });
  await checkOverflow();
  await page.locator('#modal-importar [data-close="modal-importar"]').last().click();
  assert.equal(await page.locator(".inventory-row").count(), beforeImport);
  await chooseJson(jsonFile);
  await page.locator("#btn-confirmar-importacao").click();
  await page.locator(".inventory-name").filter({ hasText: "Suco importado" }).waitFor();
  assert.equal(await page.locator(".inventory-row").count(), beforeImport + 2);
  jsonFile.Comidas[0].preco = 65;
  await chooseJson(jsonFile);
  await page.locator("#btn-confirmar-importacao").click();
  await page.locator("#modal-importar").waitFor({ state: "hidden" });
  await page
    .locator(".inventory-row")
    .filter({ hasText: "Comida por quilo" })
    .filter({ hasText: "65,00" })
    .waitFor();
  assert.equal(await page.locator(".inventory-row").count(), beforeImport + 2);
  const template = await page.request.get(base + "/produtos-exemplo.json");
  assert.equal(template.status(), 200);
  assert.deepEqual(Object.keys(await template.json()).sort(), ["Bebidas", "Comidas", "Outros"]);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const screen of ["caixa", "produtos", "vendas", "relatorio"]) {
      await page.locator("[data-screen=" + screen + "]").click();
      await checkOverflow();
      if (screen === "caixa") {
        const bebidas = await page.locator('[data-catalog="Bebidas"]').boundingBox();
        const comidas = await page.locator('[data-catalog="Comidas"]').boundingBox();
        assert.ok(
          bebidas.x + bebidas.width <= comidas.x,
          "As colunas devem manter esquerda e direita.",
        );
      }
    }
  }
  assert.deepEqual(errors, [], "Erros JavaScript no navegador");
  console.log(
    "Interface OK: bebidas à esquerda, comidas à direita, peso digitado antes de adicionar, busca preservando o peso, venda sem duplicação, histórico, resumo, edição e importação JSON.",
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
