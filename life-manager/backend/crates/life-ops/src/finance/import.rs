//! Transaction imports: B3 Investor Area exports ("Negociação" trades and "Movimentação"
//! movements) and the generic template (US stocks, crypto, anything outside B3), as XLSX or CSV.
//! The file is parsed in memory and never stored; only the transactions and a batch record are
//! kept. Rows are deduplicated by `external_ref` (a hash of date, kind, ticker, quantity, price,
//! institution and the row's occurrence among identical rows of the file), so importing the same
//! file twice adds nothing. A batch can be undone.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Cursor;

use base64::Engine;
use calamine::{Data, Reader, Xlsx};
use chrono::{Duration, NaiveDate, Utc};
use hermes_domain::error::ApiError;
use hermes_domain::events::SystemEvent;
use hermes_domain::finance::{AssetClass, CurrencyCode};
use hermes_domain::id::new_uuid_v7;
use hermes_domain::portfolio::{
    DeleteImportBatchResponse, ImportBatch, ImportBatchKind, ImportNewAsset, ImportOverride,
    ImportRow, ImportRowStatus, ImportTotals, ImportTransactionsRequest,
    ImportTransactionsResponse, TransactionKind, TransactionSource,
};
use rust_decimal::Decimal;
use rust_decimal::prelude::FromPrimitive;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::ledger::{recompute_holdings, validate_transaction};
use super::market::decode_text;
use super::symbols::{
    NumberStyle, guess_b3_class, guess_currency, guess_template_class, is_b3_ticker,
    normalize_label, normalize_tesouro_title, parse_date, parse_decimal, parse_tesouro_name,
    provider_symbol_for, strip_fractional, to_cents,
};
use crate::service::LifeOpsService;

/// Largest import accepted (decoded bytes).
pub const MAX_IMPORT_BYTES: usize = 8 * 1024 * 1024;

/// `GET /api/finance/transactions/template.csv`.
pub const TEMPLATE_CSV: &str = "date,kind,symbol,quantity,price,fees,currency,broker,notes\n\
2024-01-15,buy,AAPL,10,185.50,1.00,USD,Interactive Brokers,first lot\n\
2024-02-01,buy,BTC,0.05,42000,0,USD,Binance,\n\
2024-03-10,dividend,AAPL,10,0.24,0,USD,Interactive Brokers,quarterly dividend\n\
2024-04-02,sell,AAPL,5,170.25,1.00,USD,Interactive Brokers,\n\
15/05/2024,buy,ETH,\"0,5\",\"15000,00\",0,BRL,Mercado Bitcoin,decimal comma and dd/MM/yyyy work too\n";

// =============================================================================
// Reading XLSX / CSV into cells
// =============================================================================

#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    Empty,
    Text(String),
    Number(f64),
    Date(NaiveDate),
}

impl Cell {
    pub fn text(&self) -> String {
        match self {
            Cell::Empty => String::new(),
            Cell::Text(s) => s.trim().to_string(),
            Cell::Number(n) => {
                if n.fract() == 0.0 && n.abs() < 1e15 {
                    format!("{}", *n as i64)
                } else {
                    format!("{n}")
                }
            }
            Cell::Date(d) => d.format("%Y-%m-%d").to_string(),
        }
    }

    pub fn is_blank(&self) -> bool {
        matches!(self, Cell::Empty) || matches!(self, Cell::Text(s) if s.trim().is_empty())
    }

    pub fn decimal(&self, style: NumberStyle) -> Option<Decimal> {
        match self {
            Cell::Number(n) if n.is_finite() => {
                Decimal::from_f64(*n).map(|d| d.round_dp(8).normalize())
            }
            Cell::Text(s) => parse_decimal(s, style),
            _ => None,
        }
    }

    pub fn date(&self) -> Option<NaiveDate> {
        match self {
            Cell::Date(d) => Some(*d),
            Cell::Text(s) => parse_date(s),
            // An Excel serial date stored as a plain number.
            Cell::Number(n) if (20_000.0..80_000.0).contains(n) => excel_serial_date(*n),
            _ => None,
        }
    }
}

fn excel_serial_date(serial: f64) -> Option<NaiveDate> {
    let epoch = NaiveDate::from_ymd_opt(1899, 12, 30)?;
    epoch.checked_add_signed(Duration::days(serial.floor() as i64))
}

/// Reads the first non-empty sheet of an XLSX, or a CSV (`;`, `,` or tab separated, UTF-8 or
/// Latin-1).
pub fn read_table(bytes: &[u8], filename: &str) -> Result<Vec<Vec<Cell>>, String> {
    let is_zip = bytes.starts_with(b"PK\x03\x04");
    let lower = filename.to_ascii_lowercase();
    if is_zip || lower.ends_with(".xlsx") {
        if !is_zip {
            return Err("the file is not a valid .xlsx workbook".to_string());
        }
        return read_xlsx(bytes);
    }
    if lower.ends_with(".xls") {
        return Err("old .xls workbooks aren't supported: export as .xlsx or .csv".to_string());
    }
    Ok(read_csv(bytes))
}

fn read_xlsx(bytes: &[u8]) -> Result<Vec<Vec<Cell>>, String> {
    let mut workbook: Xlsx<_> = Xlsx::new(Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("cannot read the workbook: {e}"))?;
    for name in workbook.sheet_names() {
        let range = workbook
            .worksheet_range(&name)
            .map_err(|e| format!("cannot read sheet {name}: {e}"))?;
        let convert = |c: &Data| match c {
            Data::Empty | Data::Error(_) => Cell::Empty,
            Data::String(s) | Data::DateTimeIso(s) | Data::DurationIso(s) => Cell::Text(s.clone()),
            Data::Int(i) => Cell::Number(*i as f64),
            Data::Float(f) => Cell::Number(*f),
            Data::Bool(b) => Cell::Text(b.to_string()),
            Data::DateTime(dt) => excel_serial_date(dt.as_f64())
                .map(Cell::Date)
                .unwrap_or(Cell::Empty),
        };
        // The range starts at the first used cell: pad so line numbers match the sheet's rows.
        let first_row = range.start().map_or(0, |(r, _)| r as usize);
        let mut rows: Vec<Vec<Cell>> = vec![Vec::new(); first_row];
        rows.extend(
            range
                .rows()
                .map(|row| row.iter().map(convert).collect::<Vec<Cell>>()),
        );
        if rows.iter().any(|r| r.iter().any(|c| !c.is_blank())) {
            return Ok(rows);
        }
    }
    Err("the workbook has no data".to_string())
}

fn read_csv(bytes: &[u8]) -> Vec<Vec<Cell>> {
    let text = decode_text(bytes);
    let text = text.trim_start_matches('\u{feff}');
    let first_line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let delimiter = b";,\t"
        .iter()
        .copied()
        .max_by_key(|d| first_line.matches(*d as char).count())
        .unwrap_or(b',');
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(text.as_bytes());
    reader
        .records()
        .filter_map(Result::ok)
        .map(|rec| {
            rec.iter()
                .map(|f| {
                    if f.is_empty() {
                        Cell::Empty
                    } else {
                        Cell::Text(f.to_string())
                    }
                })
                .collect()
        })
        .collect()
}

// =============================================================================
// Recognising the format and parsing rows
// =============================================================================

#[derive(Debug, Clone)]
struct Layout {
    kind: ImportBatchKind,
    header_row: usize,
    cols: HashMap<&'static str, usize>,
}

const NEGOCIACAO_COLUMNS: &[(&str, &[&str])] = &[
    (
        "date",
        &["data do negocio", "data do negocio/pregao", "data"],
    ),
    ("side", &["tipo de movimentacao", "compra/venda", "c/v"]),
    ("market", &["mercado"]),
    ("institution", &["instituicao", "corretora"]),
    ("ticker", &["codigo de negociacao", "codigo", "ativo"]),
    ("quantity", &["quantidade"]),
    ("price", &["preco", "preco unitario"]),
    ("total", &["valor", "valor total", "valor da operacao"]),
];
const MOVIMENTACAO_COLUMNS: &[(&str, &[&str])] = &[
    ("direction", &["entrada/saida"]),
    ("date", &["data"]),
    ("movement", &["movimentacao"]),
    ("product", &["produto"]),
    ("institution", &["instituicao"]),
    ("quantity", &["quantidade"]),
    ("price", &["preco unitario", "preco"]),
    ("total", &["valor da operacao", "valor"]),
];
const TEMPLATE_COLUMNS: &[(&str, &[&str])] = &[
    ("date", &["date", "data", "trade_date"]),
    ("kind", &["kind", "type", "tipo"]),
    ("symbol", &["symbol", "ticker", "ativo"]),
    ("quantity", &["quantity", "qty", "quantidade"]),
    ("price", &["price", "preco"]),
    ("fees", &["fees", "fee", "taxas"]),
    ("currency", &["currency", "moeda"]),
    ("broker", &["broker", "corretora", "instituicao"]),
    ("notes", &["notes", "note", "notas"]),
];

fn map_columns(
    labels: &[String],
    spec: &[(&'static str, &[&str])],
) -> HashMap<&'static str, usize> {
    let mut cols = HashMap::new();
    for (key, names) in spec {
        if let Some(i) = names
            .iter()
            .find_map(|n| labels.iter().position(|l| l == n))
        {
            cols.insert(*key, i);
        }
    }
    cols
}

fn detect_layout(rows: &[Vec<Cell>]) -> Result<Layout, String> {
    for (i, row) in rows.iter().take(20).enumerate() {
        let labels: Vec<String> = row.iter().map(|c| normalize_label(&c.text())).collect();
        let has = |l: &str| labels.iter().any(|x| x == l);
        if has("codigo de negociacao") && (has("data do negocio") || has("tipo de movimentacao")) {
            let cols = map_columns(&labels, NEGOCIACAO_COLUMNS);
            for need in ["date", "side", "ticker", "quantity"] {
                if !cols.contains_key(need) {
                    return Err(format!("B3 Negociação file without the `{need}` column"));
                }
            }
            return Ok(Layout {
                kind: ImportBatchKind::B3Negociacao,
                header_row: i,
                cols,
            });
        }
        if has("entrada/saida") && has("movimentacao") && has("produto") {
            let cols = map_columns(&labels, MOVIMENTACAO_COLUMNS);
            for need in ["date", "movement", "product"] {
                if !cols.contains_key(need) {
                    return Err(format!("B3 Movimentação file without the `{need}` column"));
                }
            }
            return Ok(Layout {
                kind: ImportBatchKind::B3Movimentacao,
                header_row: i,
                cols,
            });
        }
        if has("date") && has("kind") && (has("symbol") || has("ticker")) {
            let cols = map_columns(&labels, TEMPLATE_COLUMNS);
            return Ok(Layout {
                kind: ImportBatchKind::Template,
                header_row: i,
                cols,
            });
        }
    }
    Err(
        "unrecognised file: expected a B3 Negociação or Movimentação export, or the import template \
         (date, kind, symbol, quantity, price, fees, currency, broker, notes)"
            .to_string(),
    )
}

/// One parsed row before deduplication.
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedRow {
    pub line: usize,
    pub date: Option<NaiveDate>,
    pub kind: Option<TransactionKind>,
    pub ticker: Option<String>,
    /// Display name for a new asset (B3 product description).
    pub name: Option<String>,
    pub quantity: Option<Decimal>,
    pub split_ratio: Option<Decimal>,
    pub price_cents: Option<i64>,
    pub fees_cents: i64,
    pub total_cents: Option<i64>,
    pub currency: Option<CurrencyCode>,
    pub institution: Option<String>,
    pub notes: String,
    pub status: ImportRowStatus,
    pub reason: Option<String>,
    /// Ticker from a B3 file (BRL, B3 class rules).
    pub b3: bool,
}

impl ParsedRow {
    fn new(line: usize, b3: bool) -> Self {
        Self {
            line,
            date: None,
            kind: None,
            ticker: None,
            name: None,
            quantity: None,
            split_ratio: None,
            price_cents: None,
            fees_cents: 0,
            total_cents: None,
            currency: None,
            institution: None,
            notes: String::new(),
            status: ImportRowStatus::New,
            reason: None,
            b3,
        }
    }

    fn skip(mut self, reason: impl Into<String>) -> Self {
        self.status = ImportRowStatus::Skipped;
        self.reason = Some(reason.into());
        self
    }

    fn error(mut self, reason: impl Into<String>) -> Self {
        self.status = ImportRowStatus::Error;
        self.reason = Some(reason.into());
        self
    }

    /// The dedupe key; `occurrence` counts identical earlier rows of the same file.
    pub fn external_ref(&self, occurrence: usize) -> String {
        let mut hasher = Sha256::new();
        let key = format!(
            "{}|{}|{}|{}|{}|{}|{}",
            self.date.map(|d| d.to_string()).unwrap_or_default(),
            self.kind.map(TransactionKind::as_str).unwrap_or(""),
            self.ticker.as_deref().unwrap_or(""),
            self.quantity
                .map(|q| q.normalize().to_string())
                .unwrap_or_default(),
            self.price_cents.map(|p| p.to_string()).unwrap_or_default(),
            self.institution
                .as_deref()
                .map(normalize_label)
                .unwrap_or_default(),
            occurrence
        );
        hasher.update(key.as_bytes());
        format!("imp_{}", hex::encode(hasher.finalize()))
    }

    fn dedupe_identity(&self) -> String {
        self.external_ref(0)
    }
}

fn cell<'a>(row: &'a [Cell], cols: &HashMap<&'static str, usize>, key: &str) -> &'a Cell {
    static EMPTY: Cell = Cell::Empty;
    cols.get(key).and_then(|&i| row.get(i)).unwrap_or(&EMPTY)
}

fn cents(amount: Option<Decimal>) -> Option<i64> {
    amount.map(|a| to_cents(a.abs()))
}

fn parse_negociacao(row: &[Cell], cols: &HashMap<&'static str, usize>, line: usize) -> ParsedRow {
    let mut p = ParsedRow::new(line, true);
    p.currency = Some(CurrencyCode::Brl);
    p.institution = Some(cell(row, cols, "institution").text()).filter(|s| !s.is_empty());
    p.date = cell(row, cols, "date").date();
    let raw_ticker = cell(row, cols, "ticker").text().to_ascii_uppercase();
    if !raw_ticker.is_empty() {
        p.ticker = Some(strip_fractional(&raw_ticker));
    }
    p.quantity = cell(row, cols, "quantity")
        .decimal(NumberStyle::Brazilian)
        .map(|q| q.abs());
    let price = cell(row, cols, "price").decimal(NumberStyle::Brazilian);
    let total = cell(row, cols, "total").decimal(NumberStyle::Brazilian);
    p.price_cents = cents(price).or_else(|| match (total, p.quantity) {
        (Some(t), Some(q)) if q > Decimal::ZERO => cents(Some(t / q)),
        _ => None,
    });
    p.total_cents = cents(total).or_else(|| match (price, p.quantity) {
        (Some(pr), Some(q)) => cents(Some(pr * q)),
        _ => None,
    });
    let side = normalize_label(&cell(row, cols, "side").text());
    p.kind = match side.as_str() {
        "compra" | "c" => Some(TransactionKind::Buy),
        "venda" | "v" => Some(TransactionKind::Sell),
        _ => None,
    };
    let market = normalize_label(&cell(row, cols, "market").text());
    if p.date.is_none() {
        return p.error("unreadable date");
    }
    if p.kind.is_none() {
        return p.skip(format!(
            "unsupported operation: {}",
            cell(row, cols, "side").text()
        ));
    }
    if ["opcao", "opcoes", "termo", "futuro", "exercicio"]
        .iter()
        .any(|m| market.contains(m))
    {
        return p.skip(format!(
            "unsupported market: {}",
            cell(row, cols, "market").text()
        ));
    }
    if p.ticker.is_none() {
        return p.error("missing ticker");
    }
    p
}

/// B3 product: `PETR4 - PETROLEO BRASILEIRO S.A. PETROBRAS` -> (`PETR4`, name); Tesouro titles
/// -> their normalized name; anything else `None`.
fn parse_b3_product(product: &str) -> Option<(String, Option<String>, bool)> {
    let product = product.trim();
    if let Some(key) = parse_tesouro_name(product) {
        let name = match key.maturity_date {
            Some(d) => format!("{} {}", key.title, d),
            None => format!("{} {}", key.title, key.maturity_year),
        };
        return Some((name.clone(), Some(name), true));
    }
    let (head, tail) = match product.split_once(" - ") {
        Some((h, t)) => (h.trim(), Some(t.trim().to_string())),
        None => (product, None),
    };
    let head = head.to_ascii_uppercase();
    if is_b3_ticker(&head) {
        return Some((
            strip_fractional(&head),
            tail.filter(|t| !t.is_empty()),
            false,
        ));
    }
    None
}

fn parse_movimentacao(row: &[Cell], cols: &HashMap<&'static str, usize>, line: usize) -> ParsedRow {
    let mut p = ParsedRow::new(line, true);
    p.currency = Some(CurrencyCode::Brl);
    p.institution = Some(cell(row, cols, "institution").text()).filter(|s| !s.is_empty());
    p.date = cell(row, cols, "date").date();
    p.quantity = cell(row, cols, "quantity")
        .decimal(NumberStyle::Brazilian)
        .map(|q| q.abs());
    let price = cell(row, cols, "price").decimal(NumberStyle::Brazilian);
    let total = cell(row, cols, "total").decimal(NumberStyle::Brazilian);
    p.price_cents = cents(price);
    p.total_cents = cents(total);
    let movement_raw = cell(row, cols, "movement").text();
    let movement = normalize_label(&movement_raw);
    let product = cell(row, cols, "product").text();
    let parsed_product = parse_b3_product(&product);
    let tesouro = parsed_product.as_ref().is_some_and(|(_, _, t)| *t);
    if let Some((ticker, name, _)) = &parsed_product {
        p.ticker = Some(ticker.clone());
        p.name = name.clone();
    }
    if p.date.is_none() {
        return p.error("unreadable date");
    }
    p.kind = match movement.as_str() {
        "dividendo" | "rendimento" => Some(TransactionKind::Dividend),
        "juros sobre capital proprio" => Some(TransactionKind::Jcp),
        "desdobro" => Some(TransactionKind::Split),
        "bonificacao em ativos" => Some(TransactionKind::Bonus),
        "transferencia - liquidacao" => {
            return p.skip("trade settlement: import the B3 Negociação file for trades");
        }
        "compra" if tesouro => Some(TransactionKind::Buy),
        "venda" | "resgate" | "vencimento" if tesouro => Some(TransactionKind::Sell),
        "juros" if tesouro => Some(TransactionKind::Dividend),
        _ => None,
    };
    let Some(kind) = p.kind else {
        return p.skip(format!("unsupported movement: {movement_raw}"));
    };
    if p.ticker.is_none() {
        return p.skip(format!("unsupported product: {product}"));
    }
    match kind {
        TransactionKind::Split | TransactionKind::Bonus => {
            // Shares received; a bonus may carry its attributed cost.
            p.total_cents = None;
            if kind == TransactionKind::Split {
                p.price_cents = None;
            }
        }
        TransactionKind::Buy | TransactionKind::Sell => {
            if p.price_cents.is_none()
                && let (Some(t), Some(q)) = (total, p.quantity)
                && q > Decimal::ZERO
            {
                p.price_cents = cents(Some(t / q));
            }
        }
        _ => {
            if p.total_cents.is_none()
                && let (Some(pr), Some(q)) = (price, p.quantity)
            {
                p.total_cents = cents(Some(pr * q));
            }
        }
    }
    p
}

fn parse_template(row: &[Cell], cols: &HashMap<&'static str, usize>, line: usize) -> ParsedRow {
    let mut p = ParsedRow::new(line, false);
    p.date = cell(row, cols, "date").date();
    let kind_raw = cell(row, cols, "kind").text();
    p.kind = TransactionKind::parse(&kind_raw);
    let symbol = cell(row, cols, "symbol").text();
    if !symbol.is_empty() {
        let upper = symbol.to_ascii_uppercase();
        p.ticker = Some(if upper.starts_with("TESOURO") {
            normalize_tesouro_title(&upper)
        } else if is_b3_ticker(&upper) {
            strip_fractional(&upper)
        } else {
            upper
        });
    }
    p.quantity = cell(row, cols, "quantity")
        .decimal(NumberStyle::Template)
        .map(|q| q.abs());
    let price = cell(row, cols, "price").decimal(NumberStyle::Template);
    p.price_cents = cents(price);
    p.fees_cents = cents(cell(row, cols, "fees").decimal(NumberStyle::Template)).unwrap_or(0);
    let currency_raw = cell(row, cols, "currency").text().to_ascii_uppercase();
    p.currency = match currency_raw.as_str() {
        "" => None,
        "BRL" | "R$" => Some(CurrencyCode::Brl),
        "USD" | "US$" | "$" => Some(CurrencyCode::Usd),
        _ => return p.error(format!("unsupported currency: {currency_raw} (BRL or USD)")),
    };
    p.institution = Some(cell(row, cols, "broker").text()).filter(|s| !s.is_empty());
    p.notes = cell(row, cols, "notes").text();
    if p.date.is_none() {
        return p.error("unreadable date (use YYYY-MM-DD or dd/MM/yyyy)");
    }
    let Some(kind) = p.kind else {
        return p.error(format!("unknown kind: {kind_raw}"));
    };
    if p.ticker.is_none() {
        return p.error("missing symbol");
    }
    match kind {
        TransactionKind::Dividend | TransactionKind::Jcp | TransactionKind::Fee => {
            match p.quantity {
                Some(q) if q > Decimal::ZERO => {
                    p.total_cents = price.map(|pr| to_cents((pr * q).abs()));
                }
                _ => {
                    p.quantity = Some(Decimal::ZERO);
                    p.total_cents = p.price_cents;
                }
            }
        }
        _ => {
            p.total_cents = match (price, p.quantity) {
                (Some(pr), Some(q)) => Some(to_cents((pr * q).abs())),
                _ => None,
            };
        }
    }
    p
}

/// Parses a whole file: the format it is, and one row per data line (blank lines dropped).
pub fn parse_import_file(
    bytes: &[u8],
    filename: &str,
) -> Result<(ImportBatchKind, Vec<ParsedRow>), String> {
    let table = read_table(bytes, filename)?;
    let layout = detect_layout(&table)?;
    let mut rows = Vec::new();
    for (i, row) in table.iter().enumerate().skip(layout.header_row + 1) {
        if row.iter().all(Cell::is_blank) {
            continue;
        }
        let line = i + 1;
        let mut parsed = match layout.kind {
            ImportBatchKind::B3Negociacao => parse_negociacao(row, &layout.cols, line),
            ImportBatchKind::B3Movimentacao => parse_movimentacao(row, &layout.cols, line),
            ImportBatchKind::Template => parse_template(row, &layout.cols, line),
        };
        // Footer lines ("Total", notes) have neither a date nor a ticker: drop them.
        if parsed.date.is_none() && parsed.ticker.is_none() {
            continue;
        }
        if parsed.status == ImportRowStatus::New
            && let Some(kind) = parsed.kind
            && let Err(e) = validate_transaction(
                kind,
                parsed.quantity.unwrap_or(Decimal::ZERO),
                parsed.split_ratio,
                parsed.price_cents,
                parsed.fees_cents,
                parsed.total_cents,
            )
        {
            parsed = parsed.error(e.to_string());
        }
        rows.push(parsed);
    }
    Ok((layout.kind, rows))
}

/// `external_ref` per row (identical rows of one file get increasing occurrence numbers).
pub fn assign_external_refs(rows: &[ParsedRow]) -> Vec<Option<String>> {
    let mut seen: HashMap<String, usize> = HashMap::new();
    rows.iter()
        .map(|r| {
            if r.status != ImportRowStatus::New {
                return None;
            }
            let identity = r.dedupe_identity();
            let n = seen.entry(identity).or_insert(0);
            let reference = r.external_ref(*n);
            *n += 1;
            Some(reference)
        })
        .collect()
}

/// Decodes the request's base64 (plain, URL-safe, or a `data:` URL).
pub fn decode_import_content(raw: &str) -> Result<Vec<u8>, ApiError> {
    let payload = raw.split_once("base64,").map(|(_, p)| p).unwrap_or(raw);
    let cleaned: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
    let engines = [
        base64::engine::general_purpose::STANDARD,
        base64::engine::general_purpose::URL_SAFE,
    ];
    let bytes = engines
        .iter()
        .find_map(|e| e.decode(&cleaned).ok())
        .or_else(|| {
            base64::engine::general_purpose::STANDARD_NO_PAD
                .decode(cleaned.trim_end_matches('='))
                .ok()
        })
        .ok_or_else(|| ApiError::bad_request("content_base64 is not valid base64"))?;
    if bytes.is_empty() {
        return Err(ApiError::bad_request("the file is empty"));
    }
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(ApiError::bad_request(format!(
            "the file is larger than {} MB",
            MAX_IMPORT_BYTES / (1024 * 1024)
        )));
    }
    Ok(bytes)
}

// =============================================================================
// Database: dry run, commit, list and undo
// =============================================================================

#[derive(Debug, Clone)]
struct KnownAsset {
    id: Uuid,
    currency: CurrencyCode,
}

impl LifeOpsService {
    pub async fn import_transactions(
        &self,
        req: ImportTransactionsRequest,
    ) -> Result<ImportTransactionsResponse, ApiError> {
        let bytes = decode_import_content(&req.content_base64)?;
        let filename = req.filename.trim().to_string();
        let (kind, mut parsed) =
            parse_import_file(&bytes, &filename).map_err(ApiError::bad_request)?;
        let overrides: BTreeMap<String, ImportOverride> = req
            .overrides
            .into_iter()
            .map(|(k, v)| (k.trim().to_ascii_uppercase(), v))
            .collect();

        // Existing assets by symbol, and Tesouro titles by (title, year).
        let assets: Vec<(Uuid, String, String, CurrencyCode)> =
            sqlx::query_as("SELECT id, symbol, name, currency FROM portfolio_assets")
                .fetch_all(&self.pool)
                .await?;
        let mut by_symbol: HashMap<String, KnownAsset> = HashMap::new();
        let mut by_tesouro: HashMap<(String, i32), KnownAsset> = HashMap::new();
        for (id, symbol, name, currency) in &assets {
            let known = KnownAsset {
                id: *id,
                currency: *currency,
            };
            by_symbol.insert(symbol.to_ascii_uppercase(), known.clone());
            for text in [symbol, name] {
                if let Some(key) = parse_tesouro_name(text) {
                    by_tesouro
                        .entry((key.title, key.maturity_year))
                        .or_insert(known.clone());
                }
            }
        }
        let find_asset = |ticker: &str| -> Option<KnownAsset> {
            by_symbol.get(ticker).cloned().or_else(|| {
                parse_tesouro_name(ticker)
                    .and_then(|k| by_tesouro.get(&(k.title, k.maturity_year)).cloned())
            })
        };

        // New assets (first occurrence decides the name and default currency).
        let mut new_assets: BTreeMap<String, ImportNewAsset> = BTreeMap::new();
        for row in parsed
            .iter_mut()
            .filter(|r| r.status == ImportRowStatus::New)
        {
            let Some(ticker) = row.ticker.clone() else {
                continue;
            };
            if let Some(asset) = find_asset(&ticker) {
                let row_currency = row.currency.unwrap_or(asset.currency);
                if row_currency != asset.currency {
                    let code = |c: CurrencyCode| format!("{c:?}").to_uppercase();
                    let reason = format!(
                        "{ticker} is a {} asset; this row is in {}",
                        code(asset.currency),
                        code(row_currency)
                    );
                    *row = row.clone().error(reason);
                }
                continue;
            }
            if new_assets.contains_key(&ticker) {
                let currency = new_assets[&ticker].currency;
                if row.currency.is_some_and(|c| c != currency) {
                    *row = row.clone().error(format!(
                        "{ticker} appears with different currencies in this file"
                    ));
                }
                continue;
            }
            let ov = overrides.get(&ticker).cloned().unwrap_or_default();
            let asset_class = ov.asset_class.unwrap_or_else(|| {
                if ticker.starts_with("TESOURO") {
                    AssetClass::BrFixedIncome
                } else if row.b3 {
                    guess_b3_class(&ticker)
                } else {
                    guess_template_class(&ticker)
                }
            });
            let currency = ov
                .currency
                .or(row.currency)
                .unwrap_or_else(|| guess_currency(&ticker, asset_class));
            new_assets.insert(
                ticker.clone(),
                ImportNewAsset {
                    ticker: ticker.clone(),
                    name: row.name.clone().unwrap_or_else(|| ticker.clone()),
                    asset_class,
                    currency,
                },
            );
        }

        // Duplicates: already in the ledger.
        let refs = assign_external_refs(&parsed);
        let wanted: Vec<String> = refs.iter().flatten().cloned().collect();
        let existing: BTreeSet<String> = sqlx::query_scalar(
            "SELECT external_ref FROM portfolio_transactions WHERE external_ref = ANY($1)",
        )
        .bind(&wanted)
        .fetch_all(&self.pool)
        .await?
        .into_iter()
        .collect();
        for (row, reference) in parsed.iter_mut().zip(&refs) {
            if let Some(reference) = reference
                && existing.contains(reference)
            {
                row.status = ImportRowStatus::Duplicate;
                row.reason = Some("already imported".to_string());
            }
        }
        // A new asset only used by duplicate/skipped rows isn't created.
        let used: BTreeSet<&String> = parsed
            .iter()
            .filter(|r| r.status == ImportRowStatus::New)
            .filter_map(|r| r.ticker.as_ref())
            .collect();
        new_assets.retain(|t, _| used.contains(t));

        let mut totals = ImportTotals::default();
        let rows: Vec<ImportRow> = parsed
            .iter()
            .map(|r| {
                match r.status {
                    ImportRowStatus::New => totals.new += 1,
                    ImportRowStatus::Duplicate => totals.duplicate += 1,
                    ImportRowStatus::Skipped => totals.skipped += 1,
                    ImportRowStatus::Error => totals.error += 1,
                }
                ImportRow {
                    row: r.line,
                    date: r.date,
                    kind: r.kind,
                    ticker: r.ticker.clone(),
                    quantity: r.quantity,
                    price_cents: r.price_cents,
                    total_cents: r.total_cents,
                    status: r.status,
                    reason: r.reason.clone(),
                }
            })
            .collect();
        let new_assets_list: Vec<ImportNewAsset> = new_assets.values().cloned().collect();

        if req.dry_run || totals.new == 0 {
            return Ok(ImportTransactionsResponse {
                batch_id: None,
                dry_run: req.dry_run,
                kind,
                rows,
                new_assets: new_assets_list,
                totals,
            });
        }

        // Commit: one database transaction for the batch, new assets and rows.
        let batch_id = new_uuid_v7();
        let source = match kind {
            ImportBatchKind::Template => TransactionSource::TemplateImport,
            _ => TransactionSource::B3Import,
        };
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO portfolio_import_batches (id, filename, kind, rows_total, rows_imported, \
             rows_duplicate, rows_skipped) VALUES ($1, $2, $3, $4, 0, $5, $6)",
        )
        .bind(batch_id)
        .bind(if filename.is_empty() {
            "import"
        } else {
            filename.as_str()
        })
        .bind(kind)
        .bind(rows.len() as i32)
        .bind(totals.duplicate as i32)
        .bind((totals.skipped + totals.error) as i32)
        .execute(&mut *tx)
        .await?;

        let mut asset_ids: HashMap<String, Uuid> = HashMap::new();
        let mut created_ids = Vec::new();
        let mut new_market_symbols = Vec::new();
        for asset in &new_assets_list {
            // Last price seen in the file, so the asset has a value before market data arrives.
            let last_price = parsed
                .iter()
                .filter(|r| r.ticker.as_deref() == Some(asset.ticker.as_str()))
                .filter(|r| matches!(r.kind, Some(TransactionKind::Buy | TransactionKind::Sell)))
                .max_by_key(|r| r.date)
                .and_then(|r| r.price_cents)
                .unwrap_or(0);
            let id = new_uuid_v7();
            sqlx::query(
                r#"
                INSERT INTO portfolio_assets (
                    id, symbol, name, asset_class, currency, in_portfolio, quantity, avg_cost_cents,
                    current_price_cents, target_weight_pct, thesis_md, quote_source, last_quote_at
                )
                VALUES ($1, $2, $3, $4, $5, TRUE, 0, 0, $6, 0, '', 'manual', NOW())
                "#,
            )
            .bind(id)
            .bind(&asset.ticker)
            .bind(&asset.name)
            .bind(asset.asset_class)
            .bind(asset.currency)
            .bind(last_price)
            .execute(&mut *tx)
            .await?;
            asset_ids.insert(asset.ticker.clone(), id);
            created_ids.push(id);
            if let Some(ps) =
                provider_symbol_for(&asset.ticker, asset.asset_class, asset.currency, None)
            {
                new_market_symbols.push(ps);
            }
        }

        let mut inserted = 0usize;
        let mut touched: BTreeSet<Uuid> = BTreeSet::new();
        let mut symbols: BTreeSet<String> = BTreeSet::new();
        for (row, reference) in parsed.iter().zip(&refs) {
            if row.status != ImportRowStatus::New {
                continue;
            }
            let (Some(ticker), Some(kind), Some(date)) = (&row.ticker, row.kind, row.date) else {
                continue;
            };
            let Some((asset_id, currency)) = asset_ids
                .get(ticker)
                .map(|id| (*id, new_assets[ticker].currency))
                .or_else(|| find_asset(ticker).map(|a| (a.id, a.currency)))
            else {
                continue;
            };
            let result = sqlx::query(
                r#"
                INSERT INTO portfolio_transactions (
                    id, asset_id, kind, trade_date, quantity, split_ratio, price_cents, fees_cents,
                    total_cents, currency, broker, source, import_batch_id, external_ref, notes
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
                ON CONFLICT (external_ref) DO NOTHING
                "#,
            )
            .bind(new_uuid_v7())
            .bind(asset_id)
            .bind(kind)
            .bind(date)
            .bind(row.quantity.unwrap_or(Decimal::ZERO).round_dp(8))
            .bind(row.split_ratio)
            .bind(row.price_cents)
            .bind(row.fees_cents)
            .bind(row.total_cents)
            .bind(currency)
            .bind(&row.institution)
            .bind(source)
            .bind(batch_id)
            .bind(reference)
            .bind(&row.notes)
            .execute(&mut *tx)
            .await?;
            if result.rows_affected() > 0 {
                inserted += 1;
                touched.insert(asset_id);
                symbols.insert(ticker.clone());
            }
        }
        let touched: Vec<Uuid> = touched.into_iter().collect();
        recompute_holdings(&mut tx, &touched).await?;
        sqlx::query(
            "UPDATE portfolio_import_batches SET rows_imported = $2, created_asset_ids = $3 WHERE id = $1",
        )
        .bind(batch_id)
        .bind(inserted as i32)
        .bind(&created_ids)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;

        self.emit_event(SystemEvent::PortfolioUpdated {
            reason: "import".to_string(),
            symbols: symbols.into_iter().collect(),
            timestamp: Utc::now(),
        });
        self.emit_internal(hermes_domain::internal::InternalEvent::goal_inputs([
            hermes_domain::internal::GoalInput::Finance,
        ]));
        if !new_market_symbols.is_empty() {
            self.spawn_market_backfill(new_market_symbols);
        }

        Ok(ImportTransactionsResponse {
            batch_id: Some(batch_id),
            dry_run: false,
            kind,
            rows,
            new_assets: new_assets_list,
            totals,
        })
    }

    pub async fn list_import_batches(&self) -> Result<Vec<ImportBatch>, ApiError> {
        let rows = sqlx::query_as::<_, ImportBatch>(
            "SELECT b.*, (SELECT COUNT(*) FROM portfolio_transactions t WHERE t.import_batch_id = b.id) \
             AS transactions_count FROM portfolio_import_batches b ORDER BY b.created_at DESC, b.id DESC",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    /// Undoes an import: its transactions go, holdings are recomputed, and the assets it created
    /// are removed when nothing else references them.
    pub async fn delete_import_batch(
        &self,
        batch_id: Uuid,
    ) -> Result<DeleteImportBatchResponse, ApiError> {
        let mut tx = self.pool.begin().await?;
        let created: Option<Vec<Uuid>> = sqlx::query_scalar(
            "SELECT created_asset_ids FROM portfolio_import_batches WHERE id = $1 FOR UPDATE",
        )
        .bind(batch_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(created) = created else {
            return Err(ApiError::not_found(format!(
                "Import batch {batch_id} not found"
            )));
        };
        let affected: Vec<Uuid> = sqlx::query_scalar(
            "SELECT DISTINCT asset_id FROM portfolio_transactions WHERE import_batch_id = $1",
        )
        .bind(batch_id)
        .fetch_all(&mut *tx)
        .await?;
        let symbols: Vec<String> = sqlx::query_scalar(
            "SELECT symbol FROM portfolio_assets WHERE id = ANY($1) ORDER BY symbol",
        )
        .bind(&affected)
        .fetch_all(&mut *tx)
        .await?;
        let deleted = sqlx::query("DELETE FROM portfolio_transactions WHERE import_batch_id = $1")
            .bind(batch_id)
            .execute(&mut *tx)
            .await?
            .rows_affected() as usize;
        recompute_holdings(&mut tx, &affected).await?;
        let deleted_assets = sqlx::query(
            "DELETE FROM portfolio_assets a WHERE a.id = ANY($1) \
             AND NOT EXISTS (SELECT 1 FROM portfolio_transactions t WHERE t.asset_id = a.id)",
        )
        .bind(&created)
        .execute(&mut *tx)
        .await?
        .rows_affected() as usize;
        sqlx::query("DELETE FROM portfolio_import_batches WHERE id = $1")
            .bind(batch_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;

        self.emit_event(SystemEvent::PortfolioUpdated {
            reason: "import".to_string(),
            symbols,
            timestamp: Utc::now(),
        });
        self.emit_internal(hermes_domain::internal::InternalEvent::goal_inputs([
            hermes_domain::internal::GoalInput::Finance,
        ]));
        Ok(DeleteImportBatchResponse {
            batch_id,
            deleted,
            deleted_assets,
        })
    }
}

/// Integer cents of an import row amount, for tests.
#[cfg(test)]
fn row_cents(r: &ParsedRow) -> (Option<i64>, Option<i64>) {
    (r.price_cents, r.total_cents)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::str::FromStr;

    fn d(s: &str) -> Decimal {
        Decimal::from_str(s).unwrap()
    }

    pub(crate) fn fixture(name: &str) -> Vec<u8> {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/finance")
            .join(name);
        std::fs::read(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
    }

    fn date(y: i32, m: u32, day: u32) -> Option<NaiveDate> {
        NaiveDate::from_ymd_opt(y, m, day)
    }

    fn check_negociacao(rows: &[ParsedRow]) {
        assert_eq!(rows.len(), 6, "{rows:#?}");
        let petr = &rows[0];
        assert_eq!(petr.date, date(2024, 1, 2));
        assert_eq!(petr.kind, Some(TransactionKind::Buy));
        assert_eq!(petr.ticker.as_deref(), Some("PETR4"));
        assert_eq!(petr.quantity, Some(d("100")));
        assert_eq!(row_cents(petr), (Some(3050), Some(305_000)));
        assert_eq!(petr.status, ImportRowStatus::New);
        // Fractional ticker -> base ticker; 1.000 (thousands) -> 1000 shares.
        let frac = &rows[1];
        assert_eq!(frac.ticker.as_deref(), Some("PETR4"));
        assert_eq!(frac.quantity, Some(d("7")));
        let fii = &rows[2];
        assert_eq!(fii.ticker.as_deref(), Some("HGLG11"));
        assert_eq!(fii.quantity, Some(d("1000")));
        assert_eq!(fii.price_cents, Some(16_012));
        let sell = &rows[3];
        assert_eq!(sell.kind, Some(TransactionKind::Sell));
        assert_eq!(sell.price_cents, Some(3_825));
        assert_eq!(sell.total_cents, Some(191_250));
        // Option rows are skipped with a reason.
        assert_eq!(rows[4].status, ImportRowStatus::Skipped);
        assert!(
            rows[4]
                .reason
                .as_deref()
                .unwrap()
                .contains("unsupported market")
        );
        let etf = &rows[5];
        assert_eq!(etf.ticker.as_deref(), Some("IVVB11"));
        assert_eq!(etf.status, ImportRowStatus::New);
    }

    #[test]
    fn b3_negociacao_csv_and_xlsx_parse_the_same() {
        let (kind, rows) =
            parse_import_file(&fixture("b3_negociacao.csv"), "negociacao.csv").unwrap();
        assert_eq!(kind, ImportBatchKind::B3Negociacao);
        check_negociacao(&rows);
        let (kind, rows) =
            parse_import_file(&fixture("b3_negociacao.xlsx"), "negociacao.xlsx").unwrap();
        assert_eq!(kind, ImportBatchKind::B3Negociacao);
        check_negociacao(&rows);
    }

    fn check_movimentacao(rows: &[ParsedRow]) {
        let by_line: Vec<(Option<TransactionKind>, ImportRowStatus, Option<&str>)> = rows
            .iter()
            .map(|r| (r.kind, r.status, r.ticker.as_deref()))
            .collect();
        assert_eq!(
            by_line,
            vec![
                (
                    Some(TransactionKind::Dividend),
                    ImportRowStatus::New,
                    Some("PETR4")
                ),
                (
                    Some(TransactionKind::Jcp),
                    ImportRowStatus::New,
                    Some("ITUB4")
                ),
                (
                    Some(TransactionKind::Dividend),
                    ImportRowStatus::New,
                    Some("HGLG11")
                ),
                (
                    Some(TransactionKind::Split),
                    ImportRowStatus::New,
                    Some("PETR4")
                ),
                (
                    Some(TransactionKind::Bonus),
                    ImportRowStatus::New,
                    Some("ITUB4")
                ),
                (None, ImportRowStatus::Skipped, Some("PETR4")),
                (None, ImportRowStatus::Skipped, Some("ITUB4")),
                (
                    Some(TransactionKind::Buy),
                    ImportRowStatus::New,
                    Some("TESOURO IPCA+ 2029")
                ),
            ],
            "{rows:#?}"
        );
        assert_eq!(rows[0].total_cents, Some(7_550));
        assert_eq!(rows[0].quantity, Some(d("100")));
        assert_eq!(rows[1].total_cents, Some(1_234));
        assert_eq!(rows[3].quantity, Some(d("100")));
        assert_eq!(rows[3].price_cents, None);
        assert_eq!(rows[4].quantity, Some(d("5")));
        assert!(rows[5].reason.as_deref().unwrap().contains("settlement"));
        assert!(
            rows[6]
                .reason
                .as_deref()
                .unwrap()
                .contains("unsupported movement")
        );
        assert_eq!(rows[7].quantity, Some(d("0.5")));
        assert_eq!(rows[7].price_cents, Some(300_012));
        assert_eq!(
            rows[0].name.as_deref(),
            Some("PETROLEO BRASILEIRO S.A. PETROBRAS")
        );
    }

    #[test]
    fn b3_movimentacao_csv_and_xlsx_parse_the_same() {
        let (kind, rows) = parse_import_file(&fixture("b3_movimentacao.csv"), "mov.csv").unwrap();
        assert_eq!(kind, ImportBatchKind::B3Movimentacao);
        check_movimentacao(&rows);
        let (kind, rows) = parse_import_file(&fixture("b3_movimentacao.xlsx"), "mov.xlsx").unwrap();
        assert_eq!(kind, ImportBatchKind::B3Movimentacao);
        check_movimentacao(&rows);
    }

    #[test]
    fn template_csv_parses_iso_and_brazilian_formats() {
        let (kind, rows) = parse_import_file(&fixture("template.csv"), "my-template.csv").unwrap();
        assert_eq!(kind, ImportBatchKind::Template);
        assert_eq!(rows.len(), 7, "{rows:#?}");
        assert_eq!(rows[0].ticker.as_deref(), Some("AAPL"));
        assert_eq!(rows[0].price_cents, Some(18_550));
        assert_eq!(rows[0].fees_cents, 100);
        assert_eq!(rows[0].currency, Some(CurrencyCode::Usd));
        assert_eq!(rows[1].ticker.as_deref(), Some("BTC"));
        assert_eq!(rows[1].quantity, Some(d("0.05")));
        assert_eq!(rows[2].kind, Some(TransactionKind::Dividend));
        assert_eq!(rows[2].total_cents, Some(240));
        assert_eq!(rows[4].date, date(2024, 5, 15));
        assert_eq!(rows[4].quantity, Some(d("0.5")));
        assert_eq!(rows[4].price_cents, Some(1_500_000));
        assert_eq!(rows[4].currency, Some(CurrencyCode::Brl));
        assert_eq!(rows[5].status, ImportRowStatus::Error);
        assert!(rows[5].reason.as_deref().unwrap().contains("unknown kind"));
        assert_eq!(
            rows[6].status,
            ImportRowStatus::Error,
            "a buy without a price"
        );
        // The template the API serves parses too.
        let (_, served) = parse_import_file(TEMPLATE_CSV.as_bytes(), "template.csv").unwrap();
        assert_eq!(served.len(), 5);
        assert!(
            served.iter().all(|r| r.status == ImportRowStatus::New),
            "{served:#?}"
        );
    }

    #[test]
    fn dedupe_refs_count_identical_rows() {
        let csv = "date,kind,symbol,quantity,price\n2024-01-02,buy,AAPL,1,100\n2024-01-02,buy,AAPL,1,100\n2024-01-03,buy,AAPL,1,100\n";
        let (_, rows) = parse_import_file(csv.as_bytes(), "t.csv").unwrap();
        let refs = assign_external_refs(&rows);
        let refs: Vec<String> = refs.into_iter().flatten().collect();
        assert_eq!(refs.len(), 3);
        assert_ne!(refs[0], refs[1], "identical rows still import twice");
        assert_ne!(refs[1], refs[2]);
        // Parsing again gives the same refs (re-import = duplicates).
        let (_, again) = parse_import_file(csv.as_bytes(), "t.csv").unwrap();
        assert_eq!(
            assign_external_refs(&again)
                .into_iter()
                .flatten()
                .collect::<Vec<_>>(),
            refs
        );
    }

    #[test]
    fn unknown_files_and_bad_base64_are_rejected() {
        assert!(parse_import_file(b"foo;bar\n1;2\n", "x.csv").is_err());
        assert!(parse_import_file(b"PK\x03\x04garbage", "x.xlsx").is_err());
        assert!(decode_import_content("@@@").is_err());
        assert_eq!(
            decode_import_content("data:text/csv;base64,YWJj").unwrap(),
            b"abc"
        );
        assert_eq!(decode_import_content("YWJj\n").unwrap(), b"abc");
    }
}
