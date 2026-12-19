import assert from "node:assert/strict";
import { Store } from "./control.js";
export type Route = "stub-deepseek" | "stub-subscription";
export function routeFor(id: string): Route {
  if (id === "deepseek-flash") return "stub-deepseek";
  if (id === "gpt-6.3-astra" || id === "gpt-6.2-sol")
    return "stub-subscription";
  throw Error("unverified billing route");
}
// Routes here are private local simulations only. There is no upstream transport.
export function gatewayRoute(path: string, id: string): Route {
  const route = routeFor(id);
  const expected =
    route === "stub-deepseek"
      ? "/deepseek/v1/chat/completions"
      : "/subscription/v1/responses";
  assert.equal(path, expected, "unverified provider route");
  return route;
}
export class Ledger {
  readonly store: Store;
  constructor(
    file: string,
    cap = 10000,
    readonly clock = () => new Date(),
  ) {
    assert(Number.isSafeInteger(cap) && cap > 0 && cap <= 10000);
    this.store = new Store(file);
    this.store.db.exec(`
 CREATE TABLE IF NOT EXISTS limits(id INTEGER PRIMARY KEY CHECK(id=1),cap INTEGER,known INTEGER);
 CREATE TABLE IF NOT EXISTS charges(request TEXT PRIMARY KEY,month TEXT,route TEXT,maximum INTEGER,settled INTEGER);
 `);
    this.store.run("INSERT OR IGNORE INTO limits VALUES(1,?,1)", cap);
    assert.equal(this.store.one("SELECT cap FROM limits")!.cap, cap);
  }
  exposure(month = this.clock().toISOString().slice(0, 7)) {
    // Carry every unresolved liability across the boundary.
    return Number(
      this.store.one(
        "SELECT COALESCE(SUM(COALESCE(settled,maximum)),0) AS amount FROM charges WHERE month=? OR settled IS NULL",
        month,
      )!.amount,
    );
  }
  reserve(request: string, route: Route, maximum: number) {
    assert(request && Number.isSafeInteger(maximum) && maximum <= 10000);
    assert(
      (route === "stub-deepseek" && maximum > 0) ||
        (route === "stub-subscription" && maximum === 0),
      "unverified route",
    );
    const db = this.store;
    const reserve = () => {
      const month = this.clock().toISOString().slice(0, 7);
      const limit = db.one("SELECT * FROM limits")!;
      assert(
        limit.known === 1 &&
          this.exposure(month) + maximum <= Number(limit.cap),
        "unknown or exhausted budget",
      );
      db.run(
        "INSERT INTO charges VALUES(?,?,?,?,NULL)",
        request,
        month,
        route,
        maximum,
      );
    };
    if (db.inTransaction) reserve();
    else db.tx(reserve);
  }
  settle(request: string, confirmedFen: number) {
    const settle = () => {
      const r = this.store.one(
        "SELECT * FROM charges WHERE request=?",
        request,
      );
      assert(
        r &&
          Number.isSafeInteger(confirmedFen) &&
          confirmedFen >= 0 &&
          confirmedFen <= Number(r.maximum),
      );
      if (r.settled !== null) {
        assert.equal(r.settled, confirmedFen);
        return;
      }
      this.store.run(
        "UPDATE charges SET settled=? WHERE request=?",
        confirmedFen,
        request,
      );
    };
    if (this.store.inTransaction) settle();
    else this.store.tx(settle);
  }
  unknown() {
    this.store.run("UPDATE limits SET known=0");
  }
  close() {
    this.store.db.close();
  }
}
