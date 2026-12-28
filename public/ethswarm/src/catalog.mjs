// The catalog feed for the explorer (docs/catalog-feed.md, docs/explorer-app.md, *The
// catalog*): the owners it names, in place of those the release ships. Only the owners and
// ranges: the light client's anchor stays the release's.

import { currentCatalog, entriesOf, headEntry, keptCatalog, lc1Entry, needsNewer } from '../wasm/catalog.mjs';
import { DATASETS, SEGMENTED } from './config.mjs';

/** Read again after a day; earlier, when records are missing, but at most once an hour. */
export const DAILY_S = 24 * 3600;
export const HOURLY_S = 3600;

// The catalog's entries of the shipped config's chain, in order of preference, without the
// retiring ones whose batch has run out (`paidUntil`: the publisher's overlap is over). Where this
// version cannot read a dataset's live entry, the retiring one it replaces takes its place: the
// one that reaches furthest, at least as far as every ended one, while its batch lasts. Without
// one the dataset has no entry: its ended ones alone would show an ended dataset where the
// shipped owner may still be read. blocks1 without any live entry the same, where a retiring
// one reaches further than the ended ones.
function readable(catalog, { chain, anchor }, now) {
  const today = new Date(now * 1000).toISOString().slice(0, 10); // as `paidUntil`
  const paid = (e) => (e.paidUntil ?? today) >= today;
  const end = (e) => e.last ?? Infinity;
  const datasets = [...new Set(catalog.datasets.map((e) => e.dataset))].flatMap((d) => {
    const all = entriesOf(catalog, chain, d);
    const list = all.filter((e) => e.status !== 'retiring' || paid(e));
    const unread = catalog.datasets.some((e) => e.chain === chain && e.dataset === d && e.status === 'live' && e.unknownKinds.length);
    if (list.some((e) => e.status === 'live') || (!unread && d !== 'blocks1')) return list;
    const ended = list.filter((e) => e.status === 'ended');
    const past = all.filter((e) => e.status === 'retiring' && ended.every((o) => end(o) < end(e) || (unread && end(o) === end(e))));
    const old = past
      .filter((e) => paid(e) && (d !== 'lc1' || e.firstPeriod <= anchor.period))
      .reduce((a, e) => (a && (end(a) - end(e) || (a.base ?? 0) - (e.base ?? 0)) >= 0 ? a : e), null);
    if (!old) return unread || past.length ? [] : ended;
    const rest = list.filter((e) => e !== old);
    // An index's ended entries stay before it, blocks1's are older segments below it.
    return d === 'tx1' || d === 'addr1'
      ? [...ended, old, ...rest.filter((e) => e.status !== 'ended')]
      : [{ ...old, status: 'live' }, ...rest];
  });
  return { ...catalog, datasets };
}

// The segments of a dataset (config.mjs, `segments`) from its entries: every block is the
// first entry's that covers it, in their order of preference, so no two overlap.
function segmentsOf(dataset, entries) {
  // An older blocks1 segment is read from its end record, which only an ended one has: the
  // others can only be the newest, the live one (`readable`).
  const live = entries.find((e) => e.status === 'live');
  const list = dataset === 'blocks1' ? [live, ...entries.filter((e) => e.status === 'ended')].filter(Boolean) : entries;
  const out = [];
  for (const e of list) {
    let from = e.first;
    const end = e.last ?? Infinity;
    for (const g of [...out].sort((a, b) => a.first - b.first)) {
      if (g.last < from || g.first > end) continue;
      if (g.first > from) out.push({ owner: e.owner, first: from, last: g.first - 1 });
      from = g.last + 1;
    }
    if (from <= end && from < Infinity) out.push({ owner: e.owner, first: from, last: end });
  }
  out.sort((a, b) => a.first - b.first);
  // One open segment is a plain owner: its own origin record says where it starts.
  if (out.length === 1 && out[0].last === Infinity) return [{ owner: out[0].owner, first: null, last: null }];
  return out.map((g) => ({ ...g, last: g.last === Infinity ? null : g.last }));
}

/**
 * `shipped` (config.mjs's config) with the owners the `catalog` names for its chain. A
 * dataset the catalog has no readable entry for keeps the shipped one: the catalog may be
 * older than the release, or need a newer one. So does one whose live entry is not readable,
 * unless a readable retiring one still stands in for it. No catalog: `shipped` itself.
 */
export function withCatalog(shipped, catalog, now = Date.now() / 1000) {
  if (!catalog) return shipped;
  const { chain } = shipped;
  const usable = readable(catalog, shipped, now);
  const entries = (d) => usable.datasets.filter((e) => e.dataset === d);
  const owners = { ...shipped.owners };
  const segments = { ...shipped.segments };
  let { state1Sources } = shipped;
  for (const d of SEGMENTED) {
    const list = segmentsOf(d, entries(d));
    if (!list.length) continue;
    segments[d] = list;
    owners[d] = list.at(-1).owner;
  }
  // By the release's anchor, also with another in use: the settings look for checkpoints
  // under one lc1 owner (docs/explorer-app.md, *The catalog*).
  const lc1 = lc1Entry(usable, chain, shipped.anchor.period);
  if (lc1) owners.lc1 = lc1.owner;
  // Only the live one: another says who controlled what then.
  const control = entries('control1').find((e) => e.status === 'live');
  if (control) owners.control1 = control.owner;
  const head = headEntry(usable, chain);
  if (head) owners.head = head.owner;
  // The newest state first, then older bases where a node lacks it: live, ended, retiring.
  const rank = ['live', 'ended', 'retiring'];
  const bases = entries('state1').sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status) || b.base - a.base);
  if (bases.length) {
    state1Sources = [...new Set(bases.map((e) => e.owner))].map((owner) => ({ owner, nibble: null }));
    owners.state1 = state1Sources[0].owner;
  }
  return { ...shipped, owners, segments, state1Sources };
}

/** Whether two configs read other owners or ranges. */
export function differs(a, b) {
  const of = (c) => JSON.stringify([DATASETS.map((d) => c.owners[d]), SEGMENTED.map((d) => c.segments[d]), c.state1Sources]);
  return of(a) !== of(b);
}

/**
 * Whether to read the feed again at `now` (unix seconds): never read, a day after the last
 * successful read (`at`), or, with records `missing`, an hour after the last try. A failed
 * try is not repeated within the hour either.
 */
export function due({ at = null, tried = null }, now, missing = false) {
  if (tried !== null && now - tried < HOURLY_S) return false;
  return missing || at === null || now - at >= DAILY_S;
}

/** What the page says of the catalog, from the worker's state. */
export function catalogInfo(c, chain) {
  return {
    owner: c.owner,
    index: c.catalog ? c.index : null,
    updated: c.catalog?.updated ?? null,
    at: c.at ?? null,
    error: c.error ? String(c.error.message ?? c.error) : null,
    newer: c.catalog ? needsNewer(c.catalog, chain) : [],
  };
}

// ---- for an app that settles the catalog before its first read (worker.mjs, `catalog`) ----

/**
 * `config` (`withCatalog`'s) with the shipped sources behind the catalog's: an older segment
 * also names the shipped owners of its blocks (config.mjs, `owners`), as a node may hold only
 * their copy; blocks the catalog names no segment for keep the shipped one, so that a history
 * it no longer lists is a missing record and not a shorter history; and the shipped state1
 * bases come after the catalog's.
 */
export function withShipped(shipped, config, catalog) {
  if (config === shipped) return shipped;
  const segments = { ...config.segments };
  const owners = { ...config.owners };
  const end = (g) => g.last ?? Infinity;
  const names = (g) => g.owners ?? [g.owner];
  for (const d of SEGMENTED) {
    const old = shipped.segments[d].filter((g) => g.first !== null);
    if (!old.length || segments[d] === shipped.segments[d]) continue;
    const list = segments[d].map((g) => {
      if (g.first !== null) return g;
      // One open segment: `segmentsOf` leaves its start to the origin record.
      const e = catalog.datasets.find((x) => x.dataset === d && x.chain === shipped.chain && x.owner === g.owner && x.last === null && !x.unknownKinds.length);
      return { ...g, first: e.first };
    });
    // A shipped owner may hold only a part of a segment of blocks1: cut where the shipped ones
    // start and end, as the owner to read is chosen for each segment. Not an index's: cut, it
    // would end between two of its heads.
    const cuts = d === 'blocks1' ? [...new Set(old.flatMap((o) => [o.first, end(o) + 1]))].sort((a, b) => a - b) : [];
    const parts = list.flatMap((g) => {
      if (g.last === null) return [g];
      const starts = [g.first, ...cuts.filter((n) => n > g.first && n <= g.last)];
      return starts.map((first, i) => ({ ...g, first, last: (starts[i + 1] ?? g.last + 1) - 1 }));
    });
    const out = parts.map((g) => {
      if (g.last === null) return g;
      const all = [...new Set([...names(g), ...old.filter((o) => o.first <= g.last && end(o) >= g.first).flatMap(names)])];
      return all.length > 1 ? { ...g, owners: all } : g;
    });
    for (const o of old) {
      let from = o.first;
      for (const g of [...list, { first: Infinity, last: Infinity }]) {
        if (end(g) < from) continue;
        const to = Math.min(end(o), g.first - 1);
        if (from <= to) out.push({ ...o, first: from, last: to === Infinity ? null : to });
        from = end(g) + 1;
        if (from === Infinity || from > end(o)) break;
      }
    }
    out.sort((a, b) => a.first - b.first);
    // The newest takes one owner (config.mjs, `parseSegments`).
    const { owner, first, last } = out.at(-1);
    out[out.length - 1] = { owner, first, last };
    segments[d] = out;
    owners[d] = owner;
  }
  const state1Sources = [...config.state1Sources];
  for (const s of shipped.state1Sources) if (!state1Sources.some((x) => x.owner === s.owner && x.nibble === s.nibble)) state1Sources.push(s);
  return { ...config, segments, owners, state1Sources };
}

const late = () => Object.assign(new Error('the node did not return the catalog in time'), { name: 'Late' });

/** After a node was late, the starts of an hour wait only this long for it, in ms. */
const LATE_WAIT = 1000;

/**
 * The catalog to start with on one node: `{catalog, index, owner, at, error, stale, later}`, as
 * `currentCatalog` answers, but only from a node that serves the feed. A node without it (a
 * test stack, or one that holds nothing of mainnet) may hold other publishers' copies, so
 * `catalog` is null there, whatever was kept from another node. `src`: the node itself, past
 * the cache, which answers for any node. `node` names it, to keep that it served the feed:
 * then the kept catalog is taken without a read for a day. Else the read is waited for,
 * `wait` ms at most, and for an hour after a node was late one second (`LATE_WAIT`); one that
 * is late or fails leaves the kept catalog of a node that served the feed, with `stale` true.
 * `later`: a read still going on, for the next start, or null.
 * `from`: the index of the update the release was made with; an older one is not used.
 */
export async function catalogAtStart(e2s, src, store, { owner, node, now, wait, from = 0 }, { read = currentCatalog, kept = keptCatalog } = {}) {
  const key = `catalog-node:${owner.toLowerCase()}:${node}`;
  const lateKey = `catalog-late:${owner.toLowerCase()}:${node}`;
  const isOld = (c) => c.owner.toLowerCase() === owner.toLowerCase() && c.index < from;
  // `Missing` without `noFeed`: the node has the feed, only not all of its newest update.
  const hasFeed = (error) => error.name === 'Missing' && !error.noFeed;
  const refresh = () => read(e2s, src, store, { owner, now, from }).then(async (c) => {
    // A store that fails costs the next start a read.
    if (c.catalog && (!c.error || hasFeed(c.error))) await store.put(key, now).catch(() => {});
    // The node does not serve it (any more): another's copy is not used here.
    if (c.error?.noFeed) await store.delete(key).catch(() => {});
    return c;
  });
  const none = (error, later = null) => ({ owner, catalog: null, index: null, at: null, error, later });
  const usable = (c) => (isOld(c) ? none(new Error(`the catalog's update ${c.index} is older than this release`)) : { ...c, later: null });

  const had = await kept(e2s, store, { owner });
  // One older than the release is read again now, not in a day.
  const served = had && !isOld(had) && (await store.get(key).catch(() => null));
  if (served && !due({ at: had.at }, now)) return { ...had, later: null };
  const reading = refresh();
  reading.catch(() => {});
  const lateAt = await store.get(lateKey).catch(() => null);
  const isLate = lateAt && now >= lateAt && now - lateAt < HOURLY_S;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, isLate ? Math.min(wait, LATE_WAIT) : wait, null);
  });
  const c = await Promise.race([reading, timeout]).finally(() => clearTimeout(timer));
  if (!c) {
    if (!isLate) await store.put(lateKey, now).catch(() => {});
    return served ? { ...had, stale: true, later: reading } : none(late(), reading);
  }
  if (c.error && c.catalog && !c.error.noFeed && (served || hasFeed(c.error)) && !isOld(c)) {
    return { ...c, error: null, stale: c.at !== now, later: null };
  }
  if (c.error || !c.catalog) return none(c.error ?? new Error('there is no catalog'));
  return usable(c);
}

/** `shipped` with what `catalogAtStart` found (`withCatalog`, `withShipped`), or `shipped` itself. */
export function configAtStart(shipped, catalog, now) {
  if (!catalog) return shipped;
  if (!catalog.datasets.some((e) => e.chain === shipped.chain)) throw new Error(`the catalog names nothing of chain ${shipped.chain}`);
  return withShipped(shipped, withCatalog(shipped, catalog, now), catalog);
}
