import { chromium } from "playwright";

const baseUrl = process.env.ICEVUE_BASE_URL ?? "http://127.0.0.1:8000";
const screenshotDir = process.env.ICEVUE_SCREENSHOT_DIR;
const browser = await chromium.launch({ headless: true });
const errors = [];
let createdCatalog = false;

const HOUR = 3_600_000;
const BASE_MS = Date.UTC(2026, 6, 1, 8, 0, 0);
const timelineMainId = "9223372036854775805";
const timelineBranchId = "9223372036854775806";
const timelineRootId = "7600000000000042";

function snapshot(id, offsetMs, totals, { current = false, operation = "append" } = {}) {
  const timestamp_ms = offsetMs === null ? null : BASE_MS + offsetMs;
  const summary = {};
  if (totals.records !== undefined) summary["total-records"] = totals.records;
  if (totals.files !== undefined) summary["total-data-files"] = totals.files;
  // Added counters must never be used to infer totals.
  summary["added-records"] = "999999";
  summary["added-data-files"] = "999";
  return {
    snapshot_id: id,
    parent_snapshot_id: null,
    sequence_number: null,
    timestamp_ms,
    timestamp: timestamp_ms === null ? "" : new Date(timestamp_ms).toISOString(),
    operation,
    manifest_list: null,
    summary,
    current,
  };
}

// Chronological records: 100, 150, invalid, 250, 300, negative, 400.
// Served newest-first with irregular spacing to verify the chart sorts a copy.
const unorderedChronological = [
  snapshot(7100000000000001, 0, { records: "100", files: "1" }),
  snapshot(7100000000000002, 1 * HOUR, { records: "150", files: "2" }, { operation: "overwrite" }),
  snapshot(7100000000000003, 1 * HOUR + 300_000, { records: "not-a-number", files: "3" }),
  snapshot(7100000000000004, 72 * HOUR, { records: "250", files: "4" }, { operation: "delete" }),
  snapshot(7100000000000005, 73 * HOUR, { records: "300", files: "5" }),
  snapshot(7100000000000006, 120 * HOUR, { records: "-5", files: "6" }),
  snapshot(7100000000000007, 240 * HOUR, { records: "400", files: "7" }, { current: true }),
];

const fixtureTables = {
  unordered: [
    unorderedChronological[3],
    unorderedChronological[6],
    unorderedChronological[0],
    unorderedChronological[5],
    unorderedChronological[2],
    unorderedChronological[4],
    unorderedChronological[1],
  ],
  single: [snapshot(7200000000000001, 0, { records: "42", files: "3" }, { current: true })],
  zeros: [
    snapshot(7300000000000001, 0, { records: "0", files: "5" }),
    snapshot(7300000000000002, 2 * HOUR, { records: "0", files: "5" }),
    snapshot(7300000000000003, 30 * HOUR, { records: "0", files: "5" }, { current: true }),
  ],
  missing: [
    snapshot(7400000000000001, 0, {}),
    snapshot(7400000000000002, HOUR, { records: "-1", files: "" }, { current: true }),
  ],
  equal: [
    snapshot(7500000000000001, 0, { records: "10", files: "1" }),
    snapshot(7500000000000002, 0, { records: "20", files: "2" }),
    snapshot(7500000000000003, 0, { records: "30", files: "3" }, { current: true }),
    snapshot(7500000000000004, null, { records: "40", files: "4" }),
  ],
  // Newest first, as served by the API. Includes every common operation and a null one.
  operations: [
    snapshot(7600000000000006, 5 * HOUR, { records: "60", files: "6" }, { current: true }),
    snapshot(7600000000000005, 4 * HOUR, { records: "50", files: "5" }, { operation: "delete" }),
    snapshot(7600000000000004, 3 * HOUR, { records: "40", files: "4" }, { operation: null }),
    snapshot(7600000000000003, 2 * HOUR, { records: "30", files: "3" }, { operation: "overwrite" }),
    snapshot(7600000000000002, 1 * HOUR, { records: "20", files: "2" }, { operation: "replace" }),
    snapshot(7600000000000001, 0, { records: "10", files: "1" }),
  ],
  empty: [],
  timeline: [
    { ...snapshot(Number(timelineBranchId), 4 * HOUR, {}, { operation: "replace" }), snapshot_id_text: timelineBranchId },
    { ...snapshot(Number(timelineMainId), 2 * HOUR, {}), snapshot_id_text: timelineMainId },
    snapshot(Number(timelineRootId), 0, {}, { current: true }),
  ],
};
const operationSnapshots = fixtureTables.operations;

function fixtureTable(name, snapshots) {
  return {
    namespace: "fixtures",
    name,
    identifier: `fixtures.${name}`,
    location: `s3://fixtures/${name}`,
    format_version: 2,
    metadata_location: null,
    last_updated_ms: BASE_MS,
    last_updated: new Date(BASE_MS).toISOString(),
    current_snapshot_id: snapshots.find((item) => item.current)?.snapshot_id ?? null,
    current_schema_id: 0,
    default_spec_id: 0,
    default_sort_order_id: 0,
    schemas: [{ schema_id: 0, current: true, fields: [] }],
    partition_specs: [{ spec_id: 0, current: true, fields: [] }],
    sort_orders: [{ order_id: 0, current: true, fields: [] }],
    snapshots,
    properties: {},
    refs: name === "timeline" ? {
      preview: { "snapshot-id": Number(timelineBranchId), snapshot_id_text: timelineBranchId, type: "branch" },
    } : {},
    snapshot_log: name === "timeline" ? [
      { snapshot_id: timelineRootId, timestamp_ms: BASE_MS },
      { snapshot_id: "99", timestamp_ms: BASE_MS + HOUR },
      { snapshot_id: timelineMainId, timestamp_ms: BASE_MS + 2 * HOUR },
      { snapshot_id: timelineRootId, timestamp_ms: BASE_MS + 2 * HOUR },
    ] : [],
  };
}

async function mockFixtureCatalog(page) {
  await page.route((url) => url.pathname === "/api/v1/table-health", (route) => {
    const snapshotId = new URL(route.request().url()).searchParams.get("snapshot_id");
    return route.fulfill({ json: {
      snapshot_id: snapshotId,
      threshold_bytes: 32 * 1024 ** 2,
      data_file_count: 0,
      small_file_count: 0,
      delete_file_count: 0,
      delete_file_bytes: 0,
      manifest_count: 0,
      top_partition: null,
    } });
  });
  await page.route(
    (url) => url.pathname === "/api/v1/catalog",
    (route) =>
      route.fulfill({
        json: {
          catalog: {
            id: "demo",
            name: "Fixtures",
            mode: "demo",
            connected: true,
            uri: null,
            message: null,
          },
          namespaces: [
            {
              namespace: "fixtures",
              display_name: "fixtures",
              tables: Object.keys(fixtureTables).map((name) => ({ namespace: "fixtures", name })),
            },
          ],
        },
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/table",
    (route) => {
      const name = new URL(route.request().url()).searchParams.get("name");
      return route.fulfill({ json: fixtureTable(name, fixtureTables[name]) });
    },
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function verifyCatalogInspection(page, { mobile = false } = {}) {
  async function open() {
    if (mobile) await page.getByTitle("Open catalog").first().click();
    await page.getByRole("button", { name: "Catalog inspection", exact: true }).click();
    await page.getByRole("heading", { name: "Catalog inspection", exact: true }).waitFor();
  }

  const isInspection = (url) => url.pathname === "/api/v1/catalog-inspection";
  const requested = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const inspect = async (route) => {
    const url = new URL(route.request().url());
    const name = url.searchParams.get("name");
    requested.push(name);
    await gate;
    if (name === "sessions" || name === "customers") {
      return route.fulfill({ json: {
        last_updated_ms: name === "sessions" ? 1000 : 2000,
        health: null,
        error: name === "sessions" ? "Unable to read Iceberg file size metadata" : null,
      } });
    }
    return route.continue();
  };
  await page.route(isInspection, inspect);
  try {
    await open();
    const run = page.getByRole("button", { name: "Run inspection" });
    assert(await run.isDisabled() && requested.length === 0, "Inspection should wait for selection and submit");
    const filter = page.getByRole("textbox", { name: "Filter inspection tables" });
    await filter.fill("analytics");
    for (const name of ["analytics.events", "analytics.sessions"]) {
      await page.getByRole("checkbox", { name, exact: true }).check();
    }
    await filter.fill("commerce");
    for (const name of ["commerce.customers", "commerce.orders"]) {
      await page.getByRole("checkbox", { name, exact: true }).check();
    }
    await page.getByText("4 selected", { exact: true }).waitFor();
    assert(requested.length === 0, "Selection alone started an inspection");
    let started = 0;
    const workersStarted = page.waitForRequest((request) => isInspection(new URL(request.url())) && ++started === 3);
    await run.click();
    await workersStarted;
    const result = page.getByRole("table", { name: "Catalog inspection results" });
    await result.getByText("Queued", { exact: true }).waitFor();
    assert(requested.length === 3, "Inspection exceeded its three-request concurrency limit");
    release();
    await page.getByText("4 of 4 finished", { exact: true }).waitFor();
    assert(requested.length === 4 && !requested.includes("order_events"), "Unexpected tables were inspected");
    await result.getByText("File metrics unavailable", { exact: false }).waitFor();
    await result.getByText("No snapshot", { exact: true }).waitFor();
    await result.getByRole("row").nth(1).getByRole("button", { name: "analytics.sessions" }).waitFor();
    await page.getByRole("combobox", { name: "Order by" }).selectOption("delete-count");
    await result.getByRole("row").nth(1).getByRole("button", { name: "analytics.events" }).waitFor();
    await page.getByRole("combobox", { name: "Order by" }).selectOption("small-share");
    assert(await result.getByRole("row").nth(1).getByText(/%/).count() > 0, "Missing small-file share rank");
    await assertNoHorizontalOverflow(page, "Catalog inspection");

    await result.getByRole("button", { name: "commerce.orders", exact: true }).click();
    await page.getByRole("heading", { name: "orders", exact: true }).waitFor();
    await open();
    await page.getByText("4 of 4 finished", { exact: true }).waitFor();
    await result.getByRole("button", { name: "analytics.events", exact: true }).click();
    await page.getByRole("heading", { name: "events", exact: true }).waitFor();
  } finally {
    release();
    await page.unroute(isInspection, inspect);
  }
}

async function verifyMetadataHistory(page, label) {
  const requests = [];
  const capture = (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/metadata-changes") requests.push(url.searchParams.get("version_id"));
  };
  page.on("request", capture);
  try {
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    await page.getByRole("combobox", { name: "Show", exact: true }).selectOption("metadata");
    const history = page.getByRole("list", { name: "Metadata versions" });
    const rows = history.getByRole("listitem");
    await rows.nth(2).getByText("Earliest retained version").waitFor();
    assert(requests.length === 0, `${label}: history listing read historical metadata files`);

    await rows.nth(1).getByRole("button", { name: "View metadata changes" }).click();
    const schemaChange = rows.nth(1).getByRole("region", { name: "Metadata changes", exact: true });
    await schemaChange.getByRole("table", { name: "Schema changes" })
      .getByRole("row", { name: /event_type Renamed event_name event_type/ }).waitFor();
    await schemaChange.getByText("Iceberg format versions and stored table properties match.", { exact: true }).waitFor();
    assert(requests.join() === "demo-schema", `${label}: unexpected history request ${requests}`);
    await assertNoHorizontalOverflow(page, `${label} metadata history`);

    await rows.first().getByRole("button", { name: "View metadata changes" }).click();
    const current = rows.first().getByRole("region", { name: "Metadata changes", exact: true });
    await current.getByRole("table", { name: "Partition fields" }).getByText(/event_type ← identity/).waitFor();
    await current.getByRole("table", { name: "Sort fields" }).getByText(/identity\(event_time\)/).waitFor();
    await current.getByRole("table", { name: "Table properties" })
      .getByRole("row", { name: /write.target-file-size-bytes/ }).getByText("536870912").waitFor();
    assert(await schemaChange.count() === 0, `${label}: stale history comparison remained open`);
    assert(requests.join() === "demo-schema,demo-current", `${label}: wrong metadata versions requested`);
  } finally {
    page.off("request", capture);
  }
}

async function verifySnapshotPair(page, label) {
  await page.getByRole("button", { name: /^Snapshots/ }).click();
  await page.getByRole("button", { name: "Compare snapshots", exact: true }).click();
  const panel = page.getByRole("region", { name: "Snapshot comparison", exact: true });
  const from = panel.getByRole("combobox", { name: "From snapshot" });
  const to = panel.getByRole("combobox", { name: "To snapshot" });
  await from.selectOption("ref:release-2026-07");
  await to.selectOption("ref:main");
  assert(await panel.getByRole("region", { name: "Snapshot file changes" }).count() === 0,
    `${label}: comparison should wait for submit`);
  await panel.getByRole("button", { name: "Compare files", exact: true }).click();
  const results = panel.getByRole("region", { name: "Snapshot file changes" });
  await results.getByText("Net file changes from").waitFor();
  await results.getByText("34 data", { exact: false }).first().waitFor();
  await results.getByRole("table", { name: "Affected partitions" }).getByRole("button", { name: /^View files/ }).first().click();
  await results.getByRole("table", { name: "Changed files in selected partition" }).waitFor();
  await assertNoHorizontalOverflow(page, `${label} snapshot pair`);

  await panel.getByRole("button", { name: "Swap snapshots" }).click();
  assert(await from.inputValue() === "ref:main" && await to.inputValue() === "ref:release-2026-07",
    `${label}: snapshot direction was not swapped`);
  await panel.getByRole("button", { name: "Compare files", exact: true }).click();
  const totals = results.locator(".snapshot-changes__totals > div");
  await totals.first().getByText("57 data", { exact: false }).waitFor();
  await totals.last().getByText("34 data", { exact: false }).waitFor();
  await to.selectOption("ref:main");
  await panel.getByRole("button", { name: "Compare files", exact: true }).click();
  await results.getByText("No file changes", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "Close snapshot comparison" }).click();
}

async function verifyTableHealth(page, label) {
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  const panel = page.getByRole("region", { name: "Table health" });
  await panel.getByText("Last metadata commit", { exact: true }).waitFor();
  await panel.getByText("Manifests", { exact: true }).waitFor();
  await panel.getByText(/of 625 below 32 MiB/).waitFor();
  await panel.getByText("49 fewer data files", { exact: false }).waitFor();

  await panel.getByRole("button", { name: /^Inspect small files in/ }).click();
  const files = panel.getByRole("table", { name: "Small files in selected partition" });
  await files.getByRole("row").nth(1).getByTitle("Copy file path").waitFor();
  await assertNoHorizontalOverflow(page, `${label} table health`);
  await panel.getByRole("button", { name: "Close small-file diagnostics" }).click();
  await panel.getByRole("button", { name: "Rank partitions" }).click();
  await panel.getByRole("table", { name: "Partitions with small files" }).waitFor();

  await panel.getByRole("button", { name: "View replace file changes" }).click();
  const snapshot = page.locator(".snapshot-history article");
  await snapshot.getByText("913740415582631", { exact: true }).waitFor();
  assert(await snapshot.count() === 1, `${label}: expected the focused replace snapshot`);
  await snapshot.getByRole("table", { name: "Affected partitions" }).waitFor();
}

async function verifyTimeline(page, label) {
  const timeline = page.getByRole("button", { name: "Timeline", exact: true });
  await timeline.click();
  const rows = page.getByRole("list", { name: "Table change events" }).getByRole("listitem");
  const rollback = rows.filter({ hasText: "Returned to earlier snapshot" });
  await rollback.waitFor();
  assert(await rows.count() === 4, `${label}: duplicate creation and pointer events`);
  assert(await rollback.locator("time").getAttribute("datetime") === "2026-07-29T05:48:12.000Z",
    `${label}: rollback timestamp does not come from snapshot-log`);
  await assertNoHorizontalOverflow(page, `${label} timeline`);

  await rollback.getByRole("button", { name: "Compare snapshot schemas 2 → 1" }).click();
  const from = page.getByRole("combobox", { name: "From" });
  const to = page.getByRole("combobox", { name: "To" });
  await from.waitFor();
  assert(await from.inputValue() === "2" && await to.inputValue() === "1", `${label}: wrong rollback diff`);

  await timeline.click();
  await page.getByRole("combobox", { name: "Show", exact: true }).selectOption({ label: "Snapshot creation" });
  assert(await rows.count() === 3, `${label}: rollback leaked into creation filter`);
  await page.getByRole("button", { name: "Open snapshot 913740415582630 for release-2026-07" }).click();
  const card = page.locator(".snapshot-history article");
  await card.getByText("913740415582630", { exact: true }).waitFor();
  assert(await card.count() === 1 && await page.locator(".filesize").count() === 0,
    `${label}: reference did not open focused snapshot details`);
  await card.getByRole("button", { name: "View schema 1" }).click();
  const version = page.getByRole("combobox", { name: "Version" });
  await version.waitFor();
  assert(await version.inputValue() === "1", `${label}: reference did not reach historical schema`);
}

async function verifyTimelineMetadataEdges(page, mobile) {
  await page.getByRole("button", { name: "Timeline", exact: true }).click();
  await page.getByText("Current-snapshot history is unavailable for this table.").waitFor();
  await page.getByRole("combobox", { name: "Show", exact: true }).selectOption("switches");
  await page.getByText("No current snapshot history", { exact: true }).waitFor();

  await openFixture(page, "timeline", { mobile });
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  const health = page.getByRole("region", { name: "Table health" });
  await health.getByText("Manifests", { exact: true }).waitFor();
  assert(await health.getByRole("button", { name: "View replace file changes" }).count() === 0,
    "Branch-only replace must be excluded from current lineage");
  await page.getByRole("button", { name: "Timeline", exact: true }).click();
  const rows = page.getByRole("list", { name: "Table change events" }).getByRole("listitem");
  await rows.first().getByRole("button", { name: `Open snapshot ${timelineBranchId}`, exact: true }).waitFor();
  await rows.nth(1).getByText("Returned to earlier snapshot").waitFor();
  await rows.nth(2).getByRole("button", { name: `Open snapshot ${timelineMainId}`, exact: true }).waitFor();
  await page.getByText("Snapshot metadata unavailable", { exact: true }).waitFor();
  assert(await rows.getByRole("button", { name: /^View schema/ }).count() === 0,
    "Missing snapshot schema IDs should not link to the current schema");
  await page.getByRole("button", { name: `Open snapshot ${timelineBranchId} for preview` }).click();
  await page.locator(".snapshot__id").getByText(timelineBranchId, { exact: true }).waitFor();
}

async function verifySnapshotChanges(page, label) {
  const queries = [];
  const capture = (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/snapshot-changes") queries.push(url.searchParams);
  };
  page.on("request", capture);
  try {
    await page.getByRole("button", { name: /^Snapshots/ }).click();
    const rewrite = page.locator(".snapshot--replace");
    const open = rewrite.getByRole("button", { name: "View file changes" });
    await open.waitFor();
    assert(queries.length === 0, `${label}: snapshot changes loaded before the row was expanded`);
    await open.click();
    const changes = rewrite.getByRole("region", { name: "Snapshot file changes" });
    await changes.getByText("Compared with parent snapshot").waitFor();
    const partitions = changes.getByRole("table", { name: "Affected partitions" });
    const checkout = partitions.getByRole("row").filter({ hasText: "event_type=checkout" });
    await checkout.getByText("29 data", { exact: false }).waitFor();
    await assertNoHorizontalOverflow(page, `${label} snapshot partition changes`);
    await checkout.getByRole("button", { name: /^View files/ }).click();
    const files = changes.getByRole("table", { name: "Changed files in selected partition" });
    await files.getByText("913740415582631-0000.parquet", { exact: false }).waitFor();
    await changes.getByRole("button", { name: "Next page" }).click();
    await changes.getByText("Page 2", { exact: true }).waitFor();
    assert(await files.getByRole("row").count() === 9, `${label}: unexpected file count on page 2`);
    await assertNoHorizontalOverflow(page, `${label} snapshot file changes`);
    await changes.getByRole("button", { name: "Changed partitions" }).click();
    await partitions.waitFor();
    assert(queries.every((query) => query.get("snapshot_id") === "913740415582631"),
      `${label}: changes requested for the wrong snapshot`);
    await rewrite.getByRole("button", { name: "Hide file changes" }).click();
    await changes.waitFor({ state: "detached" });
  } finally {
    page.off("request", capture);
  }
}

async function verifySmallFiles(page, label) {
  await page.getByRole("button", { name: /^Snapshots/ }).click();
  const open = page.getByRole("button", { name: "Diagnose small files by partition" });
  const diagnosis = page.getByRole("region", { name: "Small-file diagnostics" });
  await open.waitFor();
  assert(await diagnosis.count() === 0, `${label}: small-file diagnostics opened automatically`);
  await open.click();
  const partitions = diagnosis.getByRole("table", { name: "Partitions with small files" });
  await partitions.waitFor();
  assert(await diagnosis.getByLabel("Small files below").inputValue() === String(32 * 1024 ** 2),
    `${label}: incorrect default small-file threshold`);

  for (const [option, sort] of [["Small-file share", "ratio"], ["Total data size", "bytes"]]) {
    const changed = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/small-files" && url.searchParams.get("sort") === sort;
    });
    await diagnosis.getByLabel("Sort partitions by").selectOption({ label: option });
    const result = await (await changed).json();
    assert(result.snapshot_id === "913740415582632", `${label}: diagnosis switched snapshots`);
    await partitions.getByRole("row").nth(1).waitFor();
    const [first, second] = result.partitions;
    const score = (item) => sort === "ratio" ? item.small_file_count / item.data_file_count : item.total_bytes;
    assert(score(first) >= score(second), `${label}: wrong ${sort} sort order`);
  }

  await diagnosis.getByRole("button", { name: "Next page" }).click();
  await diagnosis.getByText("Page 2", { exact: true }).waitFor();
  await partitions.getByRole("button", { name: /^View small files for/ }).first().click();
  const files = diagnosis.getByRole("table", { name: "Small files in selected partition" });
  await files.getByRole("row").nth(1).getByTitle("Copy file path").waitFor();
  await assertNoHorizontalOverflow(page, `${label} small files`);
  await diagnosis.getByRole("button", { name: "Back to partitions" }).click();
  await diagnosis.getByText("Page 2", { exact: true }).waitFor();
  await diagnosis.getByLabel("Small files below").selectOption({ label: "8 MiB" });
  await diagnosis.getByText("Page 1", { exact: true }).waitFor();
  await assertNoHorizontalOverflow(page, `${label} small-file partitions`);
  await page.getByRole("button", { name: "Hide small-file diagnostics" }).click();
  await diagnosis.waitFor({ state: "detached" });
}

async function openFixture(page, name, { mobile = false } = {}) {
  if (mobile) {
    await page.getByTitle("Open catalog").first().click();
    await page.getByRole("navigation", { name: "Catalog tables" }).waitFor();
  }
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).first().click();
  await page.getByRole("heading", { name, exact: true }).waitFor();
  await page.getByRole("button", { name: /^Snapshots/ }).click();
}

async function chartState(page, metric) {
  await page.waitForFunction((name) => {
    const card = document.querySelector(`.trend-card[data-metric="${name}"]`);
    const plot = card?.querySelector(".trend-card__plot");
    if (!plot) return Boolean(card?.querySelector(".trend-card__empty"));
    const style = getComputedStyle(plot);
    const contentWidth = plot.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const renderedWidth = Number(plot.querySelector("svg")?.getAttribute("width"));
    return Math.abs(renderedWidth - Math.max(240, contentWidth)) <= 1;
  }, metric);
  return page.locator(`.trend-card[data-metric="${metric}"]`).evaluate((card) => {
    const svg = card.querySelector("svg");
    const plot = card.querySelector(".trend-card__plot");
    return {
      path: card.querySelector(".trend-line")?.getAttribute("d") ?? null,
      points: [...card.querySelectorAll(".trend-point")].map((circle) => ({
        x: Number(circle.getAttribute("cx")),
        y: Number(circle.getAttribute("cy")),
        current: circle.classList.contains("trend-point--current"),
      })),
      unknown: card.querySelectorAll(".trend-unknown").length,
      xLabels: [...card.querySelectorAll(".trend-axis--x")].map((label) => label.textContent),
      yLabels: [...card.querySelectorAll("g.trend-axis text")].map((label) => label.textContent),
      empty: card.querySelector(".trend-card__empty")?.textContent ?? null,
      svgWidth: svg ? Number(svg.getAttribute("width")) : null,
      plotWidth: plot?.clientWidth ?? null,
      cardOverflow: card.scrollWidth - card.clientWidth,
      rect: card.getBoundingClientRect().toJSON(),
    };
  });
}

function pathCommands(path) {
  return { moves: (path.match(/M/g) ?? []).length, lines: (path.match(/L/g) ?? []).length };
}

async function detailText(page, metric) {
  return page.locator(`.trend-card[data-metric="${metric}"] .trend-card__detail`).innerText();
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => {
    const view = document.querySelector(".view");
    return {
      document: document.documentElement.scrollWidth - window.innerWidth,
      view: view ? view.scrollWidth - view.clientWidth : 0,
    };
  });
  assert(overflow.document <= 0 && overflow.view <= 0, `${label}: horizontal overflow ${JSON.stringify(overflow)}`);
}

async function operationFilterState(page) {
  const select = page.locator(".snapshot-toolbar").getByRole("combobox");
  return {
    value: await select.inputValue(),
    options: await select.locator("option").allInnerTexts(),
    count: await page.locator(".snapshot-toolbar .toolbar-title span").innerText(),
    history: await page.locator(".snapshot__id code").allInnerTexts(),
    operations: await page.locator(".snapshot__body header strong").allTextContents(),
  };
}

async function selectOperation(page, label) {
  await page.locator(".snapshot-toolbar").getByRole("combobox").selectOption({ label });
}

async function verifyOperationFilter(page, { mobile, label }) {
  const ids = (items) => items.map((item) => String(item.snapshot_id)).join();
  await openFixture(page, "operations", { mobile });
  let state = await operationFilterState(page);
  assert(
    state.options.join() === "All operations,Append,Replace,Overwrite,Delete,Unknown",
    `${label}: operation options ${state.options}`,
  );
  assert(state.value === "__all__" && state.count === "6 snapshots", `${label}: default filter ${JSON.stringify(state)}`);
  assert(state.history.join() === ids(operationSnapshots), `${label}: unfiltered history ${state.history}`);
  const records = await chartState(page, "records");
  const files = await chartState(page, "data files");
  assert(records.points.length === 6 && files.points.length === 6, `${label}: operation chart points`);

  await selectOperation(page, "Append");
  state = await operationFilterState(page);
  assert(state.count === "2 of 6 snapshots", `${label}: append count ${state.count}`);
  assert(
    state.history.join() === "7600000000000006,7600000000000001" && state.operations.every((op) => op === "append"),
    `${label}: append history ${state.history}`,
  );
  const filteredRecords = await chartState(page, "records");
  const filteredFiles = await chartState(page, "data files");
  assert(
    filteredRecords.path === records.path && filteredRecords.points.length === 6,
    `${label}: records chart changed by filter`,
  );
  assert(
    filteredFiles.path === files.path && filteredFiles.points.length === 6,
    `${label}: files chart changed by filter`,
  );
  assert(/6 snapshots/.test(await page.getByRole("group", { name: /^Total records/ }).getAttribute("aria-label")),
    `${label}: chart label filtered`);

  for (const [option, id] of [
    ["Replace", "7600000000000002"],
    ["Overwrite", "7600000000000003"],
    ["Delete", "7600000000000005"],
    ["Unknown", "7600000000000004"],
  ]) {
    await selectOperation(page, option);
    state = await operationFilterState(page);
    assert(state.history.join() === id && state.count === "1 of 6 snapshots", `${label}: ${option} filter ${JSON.stringify(state)}`);
  }
  assert(state.operations.join() === "unknown", `${label}: null operation row ${state.operations}`);
  assert((await page.getByText("No matching snapshots").count()) === 0, `${label}: empty-match shown with matches`);
  await assertNoHorizontalOverflow(page, `${label} operation filter`);
  if (mobile) {
    const select = await page.locator(".snapshot-toolbar").getByRole("combobox").boundingBox();
    const viewport = page.viewportSize();
    assert(select && select.x >= 0 && select.x + select.width <= viewport.width, `${label}: filter off screen`);
  }

  // Switching tables resets the filter to all operations.
  await openFixture(page, "unordered", { mobile });
  state = await operationFilterState(page);
  assert(state.value === "__all__" && state.count === "7 snapshots", `${label}: filter not reset ${JSON.stringify(state)}`);
  assert(state.options.join() === "All operations,Append,Overwrite,Delete", `${label}: derived options ${state.options}`);
  await selectOperation(page, "Overwrite");
  assert((await operationFilterState(page)).count === "1 of 7 snapshots", `${label}: overwrite count`);
  await openFixture(page, "operations", { mobile });
  state = await operationFilterState(page);
  assert(state.value === "__all__" && state.history.length === 6, `${label}: filter not reset on return`);

  // A refresh that removes the selected operation falls back to all operations.
  await selectOperation(page, "Delete");
  fixtureTables.operations = operationSnapshots.filter((item) => item.operation !== "delete");
  try {
    // Wait for the refetch itself; the old DOM is still present until React drops the table.
    const reloaded = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/v1/table",
    );
    await page.getByTitle("Refresh table").click();
    await reloaded;
    await page.getByRole("heading", { name: "operations", exact: true }).waitFor();
    await page.locator(".snapshot-toolbar").getByRole("combobox").locator('option[value="delete"]').waitFor({ state: "detached" });
    await page.locator(".snapshot").first().waitFor();
    state = await operationFilterState(page);
    assert(
      state.value === "__all__" && state.count === "5 snapshots" && !state.options.includes("Delete"),
      `${label}: refresh fallback ${JSON.stringify(state)}`,
    );
  } finally {
    fixtureTables.operations = operationSnapshots;
  }
}

async function verifySnapshotCharts(page, { mobile }) {
  const label = mobile ? "mobile" : "desktop";

  await openFixture(page, "unordered", { mobile });
  const history = await page.locator(".snapshot__id code").allInnerTexts();
  assert(
    history.join() === fixtureTables.unordered.map((item) => String(item.snapshot_id)).join(),
    `${label}: snapshot history order changed: ${history}`,
  );
  const records = await chartState(page, "records");
  const files = await chartState(page, "data files");
  assert(records.points.length === 5, `${label}: expected 5 known record points, got ${records.points.length}`);
  assert(records.unknown === 2, `${label}: expected 2 unknown record markers, got ${records.unknown}`);
  const recordPath = pathCommands(records.path);
  assert(recordPath.moves === 3 && recordPath.lines === 2, `${label}: unexpected record gaps ${records.path}`);
  const bottom = Math.max(...records.points.map((point) => point.y));
  assert(records.points.filter((point) => point.y === bottom).length === 1, `${label}: unknown value drawn at zero`);
  assert(files.points.length === 7 && pathCommands(files.path).moves === 1, `${label}: files series broken`);
  for (let index = 1; index < files.points.length; index += 1) {
    assert(files.points[index].x > files.points[index - 1].x, `${label}: points not chronological`);
    assert(files.points[index].y < files.points[index - 1].y, `${label}: increasing totals not rising`);
  }
  // Irregular timestamps: one hour gap must be much narrower than the seven-day gap.
  assert(
    files.points[1].x - files.points[0].x < (files.points[6].x - files.points[5].x) / 10,
    `${label}: x-axis is not time-scaled`,
  );
  assert(files.points[6].current && !files.points[0].current, `${label}: current marker missing`);
  assert(records.yLabels.includes("0") && records.yLabels.length >= 3, `${label}: y-axis ${records.yLabels}`);
  assert(records.xLabels.length >= 2 && records.xLabels.every(Boolean), `${label}: x-axis ${records.xLabels}`);
  assert(records.svgWidth <= records.plotWidth && records.cardOverflow <= 0, `${label}: chart overflows card`);
  const note = await page.locator(".snapshot-trends .snapshot-trends__note").innerText();
  assert(/branches/.test(note) && /delete files/.test(note), `${label}: semantics note missing`);

  if (mobile) {
    assert(files.rect.top >= records.rect.bottom, `${label}: chart cards should stack`);
    const first = records.points[0];
    await page.locator('.trend-card[data-metric="records"] svg').tap({ position: { x: first.x, y: first.y } });
    const tapped = await detailText(page, "records");
    assert(/7100000000000001/.test(tapped) && /^100\b/.test(tapped), `${label}: tap detail ${tapped}`);
  } else {
    assert(Math.abs(files.rect.top - records.rect.top) < 1, `${label}: chart cards should be side by side`);
    const plot = page.locator('.trend-card[data-metric="records"] svg');
    const box = await plot.boundingBox();
    const last = records.points[4];
    await page.mouse.move(box.x + last.x, box.y + last.y);
    const hovered = await detailText(page, "records");
    assert(/^400/.test(hovered) && /Current/i.test(hovered) && /7100000000000007/.test(hovered), `${label}: hover ${hovered}`);
    await page.mouse.move(box.x + box.width / 2, box.y - 40);
  }

  const recordsPlot = page.getByRole("group", { name: /^Total records by snapshot time, 7 snapshots/ });
  await recordsPlot.evaluate((element) => element.blur());
  await recordsPlot.focus();
  let detail = await detailText(page, "records");
  assert(/7 of 7/.test(detail) && /Current/i.test(detail) && /400/.test(detail), `${label}: focus detail ${detail}`);
  await page.keyboard.press("Home");
  detail = await detailText(page, "records");
  assert(/1 of 7/.test(detail) && /^100/.test(detail) && /Jul 01, 2026/.test(detail), `${label}: Home ${detail}`);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  detail = await detailText(page, "records");
  assert(/3 of 7/.test(detail) && /^Unknown/.test(detail) && /7100000000000003/.test(detail), `${label}: gap detail ${detail}`);
  await page.keyboard.press("ArrowRight");
  detail = await detailText(page, "records");
  assert(/^250/.test(detail) && /delete/i.test(detail), `${label}: 250 detail ${detail}`);
  await page.keyboard.press("End");
  assert(/7 of 7/.test(await detailText(page, "records")), `${label}: End key`);
  await page.keyboard.press("Escape");
  assert(/arrow keys/.test(await detailText(page, "records")), `${label}: Escape key`);
  await assertNoHorizontalOverflow(page, label);

  await openFixture(page, "single", { mobile });
  const single = await chartState(page, "records");
  assert(single.points.length === 1 && pathCommands(single.path).lines === 0, `${label}: single point ${single.path}`);
  assert(single.xLabels.length === 1, `${label}: single point x-axis ${single.xLabels}`);
  assert(single.yLabels.join() === "0,20,40,60", `${label}: single y-axis ${single.yLabels}`);

  await openFixture(page, "zeros", { mobile });
  const zeros = await chartState(page, "records");
  const constant = await chartState(page, "data files");
  const baseline = 152; // Chart top margin plus plot height.
  assert(zeros.points.length === 3 && zeros.points.every((p) => p.y === baseline), `${label}: zero line`);
  assert(zeros.yLabels.join() === "0,1", `${label}: zero y-axis ${zeros.yLabels}`);
  assert(new Set(constant.points.map((p) => p.y)).size === 1, `${label}: constant line`);
  assert(constant.points[0].y < baseline && constant.yLabels.length >= 3, `${label}: constant y-axis ${constant.yLabels}`);
  await page.getByRole("group", { name: /^Total records/ }).focus();
  assert(/^0\b/.test(await detailText(page, "records")), `${label}: zero detail`);

  await openFixture(page, "missing", { mobile });
  const missing = await chartState(page, "records");
  assert(missing.empty?.includes("total records") && missing.path === null, `${label}: all-missing records`);
  assert((await chartState(page, "data files")).empty?.includes("total data files"), `${label}: all-missing files`);
  assert((await page.locator(".snapshot").count()) === 2, `${label}: history hidden for missing totals`);

  await openFixture(page, "equal", { mobile });
  const equal = await chartState(page, "records");
  assert(equal.points.length === 3 && new Set(equal.points.map((p) => p.x)).size === 1, `${label}: equal timestamps`);
  assert(/1 snapshot without a valid timestamp is not plotted/.test(await page.locator(".snapshot-trends .snapshot-trends__note").innerText()),
    `${label}: untimed note`);
  await page.getByRole("group", { name: /^Total records by snapshot time, 3 snapshots/ }).focus();
  const seen = [];
  await page.keyboard.press("Home");
  for (let index = 0; index < 3; index += 1) {
    seen.push((await detailText(page, "records")).match(/75000000000000\d\d/)?.[0]);
    await page.keyboard.press("ArrowRight");
  }
  assert(new Set(seen).size === 3, `${label}: equal timestamps not individually reachable ${seen}`);
  await assertNoHorizontalOverflow(page, `${label} equal`);

  await verifyOperationFilter(page, { mobile, label });

  await openFixture(page, "empty", { mobile });
  await page.getByText("No snapshots", { exact: true }).waitFor();
  assert((await page.locator(".snapshot-trends").count()) === 0, `${label}: charts shown without snapshots`);
}

async function verifySchemaComparison(page, label) {
  await page.getByRole("button", { name: /^Schema/ }).click();
  const filter = page.getByPlaceholder("Filter fields");
  await filter.fill("event_id");
  await page.getByRole("button", { name: "Compare versions" }).click();
  const from = page.getByRole("combobox", { name: "From", exact: true });
  const to = page.getByRole("combobox", { name: "To", exact: true });
  assert(await from.inputValue() === "1" && await to.inputValue() === "2", `${label}: default schema pair`);

  const changes = page.getByRole("table", { name: "Schema changes" });
  const rows = () => changes.locator("tbody tr").evaluateAll((items) =>
    items.map((row) => Array.from(row.cells, (cell) => cell.textContent)),
  );
  const expected = [
    ["3", "event_type", "Renamed", "event_name", "event_type"],
    ["3", "event_type", "Documentation changed", "—", "Event category used for partitioning."],
    ["4", "user_id", "Type changed", "int", "long"],
    ["4", "user_id", "Requiredness changed", "Required", "Optional"],
    ["8", "context.country", "Renamed", "country_code", "country"],
    ["6", "amount", "Added", "—", "decimal(18, 2) · Optional"],
    ["12", "legacy_source", "Removed", "string · Optional", "—"],
  ];
  const forward = await rows();
  assert(JSON.stringify(forward) === JSON.stringify(expected), `${label}: schema changes ${JSON.stringify(forward)}`);
  await assertNoHorizontalOverflow(page, `${label} schema comparison`);

  await from.selectOption("2");
  await page.getByText("No field changes", { exact: true }).waitFor();
  await to.selectOption("1");
  const reverse = await rows();
  assert(reverse.some((row) => row.join("|") === "8|context.country_code|Renamed|country|country_code"),
    `${label}: reverse nested rename`);
  assert(reverse.some((row) => row.join("|") === "6|amount|Removed|decimal(18, 2) · Optional|—"),
    `${label}: reverse field removal`);
  await page.getByRole("button", { name: "Back to fields" }).click();
  assert(await filter.inputValue() === "event_id", `${label}: field filter was reset`);
  assert(await page.getByRole("combobox", { name: "Version" }).inputValue() === "2",
    `${label}: field version was reset`);
}

async function verifyCrossCatalogComparison(page, label) {
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  const catalog = page.getByRole("combobox", { name: "Target Catalog" });
  const table = page.getByRole("combobox", { name: "Target table" });
  await page.getByText("No field changes", { exact: true }).waitFor();
  assert(await catalog.inputValue() === "e2e-demo", `${label}: wrong default target Catalog`);
  assert(await table.inputValue() === '["analytics","events"]', `${label}: same-name table not selected`);
  await page.getByText("Partition specs match.", { exact: true }).waitFor();
  await page.getByText("Sort orders match.", { exact: true }).waitFor();

  const targetRoute = (url) => url.pathname === "/api/v1/table" &&
    url.searchParams.get("catalog_id") === "e2e-demo" && url.searchParams.get("name") === "events";
  const modifyTarget = async (route) => {
    const original = await route.fetch();
    const detail = await original.json();
    const reassignIds = (fields) => fields.map((field) => ({
      ...field,
      id: field.id + 1000,
      name: field.name === "amount" ? "total_amount" : field.name,
      type: field.id === 8 ? "int" : field.type,
      children: reassignIds(field.children ?? []),
    }));
    detail.schemas.find((item) => item.current).fields = [
      ...reassignIds(detail.schemas.find((item) => item.current).fields),
      { id: 8, name: "context.country", type: "string", required: false, doc: null },
    ];
    detail.current_schema_id = 20;
    detail.schemas.find((item) => item.current).schema_id = 20;
    const spec = detail.partition_specs.find((item) => item.current);
    spec.spec_id = 42;
    detail.default_spec_id = 42;
    spec.fields = spec.fields.map((field) => ({ ...field, field_id: field.field_id + 1000, source_id: field.source_id + 1000 }));
    spec.fields.push({ field_id: 777, source_id: 1008, name: "country_bucket", transform: "bucket[16]" });
    const order = detail.sort_orders.find((item) => item.current);
    order.order_id = 37;
    detail.default_sort_order_id = 37;
    order.fields[0] = { source_id: 1008, transform: "identity", direction: "asc", null_order: "nulls-first" };
    detail.properties["write.target-file-size-bytes"] = "268435456";
    detail.properties["test.empty"] = "";
    detail.format_version = 3;
    await route.fulfill({ response: original, json: detail });
  };

  await page.route(targetRoute, modifyTarget);
  try {
    await table.selectOption({ label: "analytics.sessions" });
    await page.locator(".comparison-tables").getByText("analytics.sessions", { exact: true }).waitFor();
    await table.selectOption({ label: "analytics.events" });
    const schema = page.getByRole("table", { name: "Schema changes" });
    const rows = schema.locator("tbody tr");
    await schema.getByText('"context.country"', { exact: true }).waitFor();
    const actual = await rows.evaluateAll((items) => Array.from(items, (row) =>
      Array.from(row.cells, (cell) => cell.textContent).join("|")));
    assert(actual.includes("context.country|Type changed|string|int"), `${label}: missing nested change`);
    assert(actual.includes('"context.country"|Added|—|string · Optional'), `${label}: dotted path collision`);
    assert(actual.some((row) => row.startsWith("amount|Removed|")) &&
      actual.some((row) => row.startsWith("total_amount|Added|")), `${label}: cross-Catalog rename inference`);
    assert(!actual.some((row) => row.startsWith("event_id|")), `${label}: field ID caused false schema drift`);
    const partitions = page.getByRole("table", { name: "Partition fields" });
    await partitions.getByText("country_bucket ← bucket[16](context.country)", { exact: true }).waitFor();
    assert(await partitions.locator("tbody tr").count() === 1, `${label}: spec IDs caused false partition drift`);
    await page.getByRole("table", { name: "Sort fields" })
      .getByText("identity(context.country) · asc · nulls-first", { exact: true }).waitFor();
    const properties = page.getByRole("table", { name: "Table properties", exact: true });
    await properties.getByRole("row", { name: /write.target-file-size-bytes/ }).getByText("268435456").waitFor();
    await properties.getByRole("row", { name: /Iceberg format version/ }).getByText("Changed").waitFor();
    await properties.getByRole("row", { name: /test.empty/ }).getByText('\"\"', { exact: true }).waitFor();
    await page.getByRole("checkbox", { name: "Show matching values" }).check();
    await schema.getByRole("row", { name: /event_id Matching/ }).waitFor();
    assert(await partitions.locator("tbody tr").count() === 3, `${label}: matching partitions missing`);
    await assertNoHorizontalOverflow(page, `${label} cross-Catalog comparison`);
  } finally {
    await page.unroute(targetRoute, modifyTarget);
  }
}

async function verifyCatalogTestFeedback() {
  // Failed requests log network errors to the console, so use an isolated page.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.getByTitle("Catalog settings").click();
    await page.getByRole("dialog", { name: "Catalog connections" }).waitFor();
    await page.getByTitle("Add catalog").click();
    await page.getByLabel("Catalog ID").fill("e2e-s3tables");
    await page.getByLabel("Display name").fill("E2E S3 Tables");
    await page.getByRole("button", { name: "REST", exact: true }).click();
    await page.getByLabel("REST Catalog URI").fill("https://s3tables.us-east-1.amazonaws.com/iceberg");

    const detail =
      "Unable to connect to the Iceberg catalog. The catalog rejected the request (HTTP 403). " +
      "Amazon S3 Tables requires SigV4-signed requests.";
    let release;
    const released = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/v1/catalogs/test**", async (route) => {
      await released;
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ detail, code: "catalog" }),
      });
    });
    await page.getByRole("button", { name: "Test connection" }).click();
    const pending = page.getByRole("button", { name: "Testing…" });
    await pending.waitFor();
    assert(await pending.isDisabled(), "Test button should be disabled while testing");
    assert(await page.getByRole("button", { name: "Save" }).isDisabled(),
      "Save should be disabled while testing");
    release();
    const alert = page.getByRole("alert");
    await alert.waitFor();
    const text = await alert.innerText();
    assert(text.startsWith("Connection test failed."), `Unexpected failure text: ${text}`);
    assert(text.includes("requires SigV4"), "Upstream catalog error should be visible");
    assert(await page.getByRole("button", { name: "Test connection" }).isEnabled(),
      "Test button should re-enable after a failure");

    await page.unroute("**/api/v1/catalogs/test**");
    await page.route("**/api/v1/catalogs/test**", (route) =>
      route.fulfill({ status: 500, contentType: "text/plain", body: "Internal Server Error" }));
    await page.getByRole("button", { name: "Test connection" }).click();
    await page.getByText("could not complete the request (HTTP 500)", { exact: false }).waitFor();

    await page.unroute("**/api/v1/catalogs/test**");
    await page.route("**/api/v1/catalogs/test**", (route) => route.abort("connectionrefused"));
    await page.getByRole("button", { name: "Test connection" }).click();
    await page.getByText("Unable to reach the Icevue server", { exact: false }).waitFor();
  } finally {
    await page.close();
  }
}

try {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  desktop.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  desktop.on("pageerror", (error) => errors.push(error.message));

  await desktop.goto(baseUrl, { waitUntil: "networkidle" });
  await desktop.getByRole("heading", { name: "events" }).waitFor();
  const logoLoaded = await desktop.locator(".brand-logo").evaluate(
    (image) => image.complete && image.naturalWidth > 0,
  );
  if (!logoLoaded) throw new Error("Icevue logo failed to load");
  if (screenshotDir) {
    await desktop.screenshot({
      path: `${screenshotDir}/screenshot.png`,
      fullPage: false,
    });
  }

  await verifyCatalogTestFeedback();

  await desktop.getByTitle("Catalog settings").click();
  await desktop.getByRole("dialog", { name: "Catalog connections" }).waitFor();
  await desktop.getByTitle("Add catalog").click();
  await desktop.getByLabel("Catalog ID").fill("e2e-demo");
  await desktop.getByLabel("Display name").fill("E2E Demo");
  await desktop.getByRole("button", { name: "Demo", exact: true }).click();
  await desktop.getByRole("button", { name: "Test connection" }).click();
  await desktop.getByText("Connected to E2E Demo").waitFor();
  await desktop.getByRole("button", { name: "Save" }).click();
  createdCatalog = true;
  await desktop.getByText("Catalog configuration saved.").waitFor();
  if (screenshotDir) {
    await desktop.screenshot({
      path: `${screenshotDir}/catalog-settings.png`,
      fullPage: false,
    });
  }
  await desktop.getByTitle("Close settings").click();
  await desktop.getByLabel("Select catalog").selectOption("e2e-demo");
  await desktop.getByRole("heading", { name: "events" }).waitFor();
  await desktop.getByLabel("Select catalog").selectOption("demo");
  await desktop.getByRole("heading", { name: "events" }).waitFor();
  await verifySchemaComparison(desktop, "desktop");
  await verifyTableHealth(desktop, "desktop");
  await verifySnapshotChanges(desktop, "desktop");
  await verifySnapshotPair(desktop, "desktop");
  await verifySmallFiles(desktop, "desktop");
  await verifyTimeline(desktop, "desktop");
  await verifyMetadataHistory(desktop, "desktop");
  await verifyCrossCatalogComparison(desktop, "desktop");
  await verifyCatalogInspection(desktop);

  const expectedViews = [
    ["Schema", "event_id"],
    ["Partitions", "90 partitions"],
    ["Snapshots", "57 → 8"],
    ["Properties", "write.parquet.compression-codec"],
    ["Overview", "Table identity"],
  ];
  for (const [tab, content] of expectedViews) {
    await desktop.getByRole("button", { name: new RegExp(`^${tab}`) }).click();
    await desktop.getByText(content, { exact: false }).first().waitFor();
    if (tab === "Snapshots") {
      const cards = await desktop.locator(".snapshot-trends .trend-card").count();
      if (cards !== 2) throw new Error(`Expected 2 snapshot trend cards, found ${cards}`);
    }
  }

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await mobile.goto(baseUrl, { waitUntil: "networkidle" });
  await mobile.getByRole("heading", { name: "events" }).waitFor();
  await verifySchemaComparison(mobile, "mobile");
  await verifyTableHealth(mobile, "mobile");
  await verifySnapshotChanges(mobile, "mobile");
  await verifySnapshotPair(mobile, "mobile");
  await verifySmallFiles(mobile, "mobile");
  await verifyTimeline(mobile, "mobile");
  await verifyMetadataHistory(mobile, "mobile");
  await verifyCrossCatalogComparison(mobile, "mobile");
  await verifyCatalogInspection(mobile, { mobile: true });
  await mobile.getByTitle("Open catalog").first().click();
  await mobile.getByRole("navigation", { name: "Catalog tables" }).waitFor();
  await mobile.getByRole("button", { name: /orders/ }).first().click();
  await mobile.getByRole("heading", { name: "orders" }).waitFor();

  await desktop.getByTitle("Catalog settings").click();
  await desktop.getByRole("button", { name: /E2E Demo/ }).click();
  desktop.once("dialog", (dialog) => dialog.accept());
  await desktop.getByTitle("Delete catalog").click();
  await desktop.locator('option[value="e2e-demo"]').waitFor({ state: "detached" });
  createdCatalog = false;
  await desktop.getByTitle("Close settings").click();
  await desktop.getByRole("button", { name: "Compare", exact: true }).click();
  await desktop.getByText("Add another Catalog", { exact: true }).waitFor();

  for (const [viewport, mobile] of [
    [{ width: 1440, height: 900 }, false],
    [{ width: 390, height: 844 }, true],
  ]) {
    const context = await browser.newContext({ viewport, timezoneId: "UTC", hasTouch: mobile });
    const page = await context.newPage();
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await mockFixtureCatalog(page);
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "unordered", exact: true }).waitFor();
    await page.getByRole("button", { name: /^Schema/ }).click();
    await page.getByRole("combobox", { name: "Version" }).waitFor();
    assert(await page.getByRole("button", { name: "Compare versions" }).count() === 0,
      "Single schema should not offer a comparison");
    await verifyTimelineMetadataEdges(page, mobile);
    await verifySnapshotCharts(page, { mobile });
    await context.close();
  }

  if (errors.length) {
    throw new Error(`Browser console errors:\n${errors.join("\n")}`);
  }
  console.log("UI verification passed for desktop and mobile viewports.");
} finally {
  if (createdCatalog) {
    await fetch(`${baseUrl}/api/v1/catalogs/e2e-demo`, { method: "DELETE" }).catch(() => {});
  }
  await browser.close();
}
