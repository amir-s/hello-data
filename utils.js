const cheerio = require("cheerio");

async function getImage(index = 0) {
  const URL = `https://www.bing.com/HPImageArchive.aspx?format=js&idx=${index}&n=1`;
  const response = await fetch(URL);
  const {
    images: [{ url, copyright, copyrightlink: link, title }],
  } = await response.json();
  return {
    title,
    url: `https://bing.com${url}`,
    link,
    description: parseDescription(copyright),
  };
}

function parseDescription(description) {
  const parsed = /([^,]*)(?:, )?(.*) \(©([^\/]*)\/?(.*)\)/.exec(description);

  if (!parsed) {
    return {
      title: "",
      location: "",
      photographer: "",
      source: "",
    };
  }

  return {
    title: parsed[1].trim(),
    location: parsed[2].trim(),
    photographer: parsed[3].trim(),
    source: parsed[4].trim(),
  };
}

const MARKETS = [
  "TSE",
  "TSX",
  "TSX-V",
  "NASDAQ",
  "NYSE",
  "AMEX",
  "OTCBB",
  "INDEXSP",
];

class StockUpstreamError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "StockUpstreamError";
  }
}

function yahooStockSymbol(symbol, market) {
  if (market === "INDEXSP") {
    return ["INX", ".INX", "SPX", ".SPX"].includes(symbol) ? "^GSPC" : symbol;
  }
  const suffix = { TSE: ".TO", TSX: ".TO", "TSX-V": ".V" }[market];
  const base = suffix && symbol.endsWith(suffix) ? symbol.slice(0, -suffix.length) : symbol;
  return base.replace(/\./g, "-") + (suffix || "");
}

function signedStockValue(value, digits) {
  const rounded = Number(value.toFixed(digits));
  return `${rounded < 0 ? "" : "+"}${rounded.toFixed(digits)}`;
}

async function getStock(symbol, market = "NYSE") {
  if (!MARKETS.includes(market) || !symbol) {
    return null;
  }

  symbol = symbol.toUpperCase();
  const sourceSymbol = yahooStockSymbol(symbol, market);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sourceSymbol)}?interval=1d&range=1d`;
  let response;
  let payload;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": "hello-data/1.0" },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok && response.status !== 404) {
      throw new Error(`Yahoo Finance returned HTTP ${response.status}`);
    }
    payload = await response.json();
  } catch (cause) {
    throw new StockUpstreamError("Stock data source request failed", { cause });
  }

  const chart = payload?.chart;
  if (chart?.error?.code === "Not Found") return null;
  if (!response.ok || chart?.error || !Array.isArray(chart?.result) || chart.result.length !== 1) {
    throw new StockUpstreamError("Stock data source returned an invalid response");
  }

  const meta = chart.result[0]?.meta;
  const price = meta?.regularMarketPrice;
  // With range=1d, chartPreviousClose is the previous trading session's close.
  const previousClose = meta?.chartPreviousClose;
  if (meta?.symbol !== sourceSymbol || !Number.isFinite(price) || price <= 0 ||
      !Number.isFinite(previousClose) || previousClose <= 0 ||
      typeof meta?.currency !== "string" || !/^[A-Z]{3}$/.test(meta.currency)) {
    throw new StockUpstreamError("Stock data source returned an incomplete quote");
  }
  const change = price - previousClose;
  const changePercentage = change / previousClose * 100;
  if (!Number.isFinite(changePercentage)) {
    throw new StockUpstreamError("Stock data source returned an invalid price change");
  }
  const digits = Number.isInteger(meta.priceHint) && meta.priceHint >= 0 && meta.priceHint <= 8
    ? meta.priceHint : 2;

  return {
    symbol,
    market,
    price: price.toFixed(digits),
    change: signedStockValue(change, digits),
    changePercentage: signedStockValue(changePercentage, 2),
    currency: meta.currency,
  };
}

async function getCrypto(id) {
  try {
    const r = await fetch(
      `https://api.cryptowat.ch/markets/kraken/${id}usd/summary`
    );
    const d = await r.json();

    return {
      id: id.toUpperCase(),
      symbol: id.toUpperCase(),
      price: d.result.price.last,
      currency: "USD",
      changePercentage: d.result.price.change.percentage.toFixed(3),
    };
  } catch (_) {
    return null;
  }
}
async function getWeather(city) {
  try {
    const r = await fetch(
      `https://www.google.com/search?q=${escape(city)}+weather`
    );
    const d = await r.text();
    const $ = cheerio.load(d);
    const location = $('span:contains("Weather").BNeawe')
      .parent()
      .prev()
      .prev()
      .text();

    const data = [];
    $('span:contains("Weather").BNeawe')
      .parent()
      .parent()
      .parent()
      .find("div.BNeawe > div")
      .each(function () {
        data.push($(this).text());
      });

    const [temperatureString, detail] = data;
    const temperature = temperatureString.replace(/[^\d]/g, "");
    const label = detail.split("\n").pop();

    return {
      location,
      temperature,
      label,
    };
  } catch (_) {
    return null;
  }
}

module.exports = {
  getImage,
  parseDescription,
  getStock,
  StockUpstreamError,
  getCrypto,
  getWeather,
};
