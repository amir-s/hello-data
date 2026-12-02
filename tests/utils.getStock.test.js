const test = require("node:test");
const assert = require("node:assert/strict");
const { getStock, StockUpstreamError } = require("../utils");

function quote(meta = {}) {
  return { chart: { result: [{ meta: {
    symbol: "NVDA", regularMarketPrice: 152.88, chartPreviousClose: 156.42,
    currency: "USD", priceHint: 2, ...meta,
  } }], error: null } };
}

test("returns regular-session prices and signed changes in the existing schema", async (t) => {
  t.mock.method(global, "fetch", async (url, options) => {
    assert.equal(url, "https://query1.finance.yahoo.com/v8/finance/chart/NVDA?interval=1d&range=1d");
    assert.equal(options.headers.accept, "application/json");
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(quote({ postMarketPrice: 999, preMarketPrice: 888 }));
  });
  assert.deepEqual(await getStock("nvda"), {
    symbol: "NVDA", market: "NYSE", price: "152.88", change: "-3.54",
    changePercentage: "-2.26", currency: "USD",
  });
});

test("preserves gains, unchanged prices, and provider price precision", async (t) => {
  for (const [price, previousClose, digits, expectedPrice, change, percentage] of [
    [105, 100, 2, "105.00", "+5.00", "+5.00"],
    [100, 100, 2, "100.00", "+0.00", "+0.00"],
    [99.99999, 100, 2, "100.00", "+0.00", "+0.00"],
    [0.0123, 0.012, 4, "0.0123", "+0.0003", "+2.50"],
    [105, 100, 100, "105.00", "+5.00", "+5.00"],
  ]) {
    t.mock.method(global, "fetch", async () => Response.json(quote({
      regularMarketPrice: price, chartPreviousClose: previousClose, priceHint: digits,
    })));
    const result = await getStock("NVDA");
    assert.equal(result.price, expectedPrice);
    assert.equal(result.change, change);
    assert.equal(result.changePercentage, percentage);
  }
});

test("maps Canadian listings, share classes, and S&P 500 symbols", async (t) => {
  for (const [symbol, market, sourceSymbol, currency] of [
    ["NVDA", "NASDAQ", "NVDA", "USD"],
    ["SHOP", "TSX", "SHOP.TO", "CAD"],
    ["SHOP", "TSE", "SHOP.TO", "CAD"],
    ["SHOP.TO", "TSX", "SHOP.TO", "CAD"],
    ["ABC", "TSX-V", "ABC.V", "CAD"],
    ["ABC.V", "TSX-V", "ABC.V", "CAD"],
    ["BRK.B", "NYSE", "BRK-B", "USD"],
    ["INX", "INDEXSP", "^GSPC", "USD"],
  ]) {
    t.mock.method(global, "fetch", async (url) => {
      assert.equal(decodeURIComponent(new URL(url).pathname.split("/").pop()), sourceSymbol);
      return Response.json(quote({ symbol: sourceSymbol, currency }));
    });
    const result = await getStock(symbol, market);
    assert.equal(result.symbol, symbol);
    assert.equal(result.market, market);
    assert.equal(result.currency, currency);
  }
});

test("rejects unsupported markets and empty symbols without fetching", async (t) => {
  const fetchMock = t.mock.method(global, "fetch", () => assert.fail("unexpected request"));
  assert.equal(await getStock("NVDA", "INVALID"), null);
  assert.equal(await getStock(""), null);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("only confirmed unknown symbols return null", async (t) => {
  for (const status of [200, 404]) {
    t.mock.method(global, "fetch", async () => Response.json({
      chart: { result: null, error: { code: "Not Found", description: "No data found, symbol may be delisted" } },
    }, { status }));
    assert.equal(await getStock("INVALIDSTOCK12345"), null);
  }
});

test("HTTP errors, including generic 404s, are upstream failures", async (t) => {
  for (const status of [401, 403, 404, 429, 500, 503]) {
    t.mock.method(global, "fetch", async () => new Response("Provider error", { status }));
    await assert.rejects(getStock("NVDA"), StockUpstreamError);
  }
});

test("network errors, timeouts, and invalid JSON are upstream failures", async (t) => {
  for (const cause of [new TypeError("fetch failed"), new DOMException("Timed out", "TimeoutError")]) {
    t.mock.method(global, "fetch", async () => { throw cause; });
    await assert.rejects(getStock("NVDA"), (error) => error instanceof StockUpstreamError && error.cause === cause);
  }
  t.mock.method(global, "fetch", async () => new Response("<html>Access denied</html>"));
  await assert.rejects(getStock("NVDA"), StockUpstreamError);
});

test("applies a ten-second timeout to the provider request", async (t) => {
  t.mock.method(AbortSignal, "timeout", (milliseconds) => {
    assert.equal(milliseconds, 10000);
    return AbortSignal.abort(new DOMException("Timed out", "TimeoutError"));
  });
  t.mock.method(global, "fetch", async (_, { signal }) => { signal.throwIfAborted(); });
  await assert.rejects(getStock("NVDA"), StockUpstreamError);
});

test("provider errors and malformed or incomplete quotes are upstream failures", async (t) => {
  for (const payload of [
    null, {}, { chart: { result: [] } },
    { chart: { result: null, error: { code: "Unauthorized" } } },
    quote({ symbol: "AAPL" }), quote({ regularMarketPrice: null }),
    quote({ regularMarketPrice: "152.88" }), quote({ regularMarketPrice: 0 }),
    quote({ chartPreviousClose: null }), quote({ chartPreviousClose: 0 }),
    quote({ currency: undefined }), quote({ currency: "" }),
  ]) {
    t.mock.method(global, "fetch", async () => Response.json(payload));
    await assert.rejects(getStock("NVDA"), StockUpstreamError);
  }
});
