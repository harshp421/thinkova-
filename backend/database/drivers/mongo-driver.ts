import { AsyncLocalStorage } from "node:async_hooks";
import { MongoClient, Db, type ClientSession, type Document } from "mongodb";
import type {
  IDatabaseDriver,
  SupportedDialect,
  DatabaseDriverStatus,
  QueryFilter,
  QueryOptions,
} from "./interface";

function mongoQuery(filter?: QueryFilter) {
  return Object.fromEntries(Object.entries(filter ?? {}).filter(([, value]) => value !== undefined));
}

type Lookup = { resolve: (rows: Document[]) => void; reject: (error: unknown) => void };
type Group = Map<string, Lookup>;

/**
 * MongoDB Production Database Driver
 * High-performance driver for MongoDB Atlas and self-hosted MongoDB clusters.
 * Translates universal query filters into MongoDB BSON/JSON operations.
 */
export class MongoDatabaseDriver implements IDatabaseDriver {
  public readonly name: string = "mongodb";
  public readonly dialect: SupportedDialect = "mongodb";

  private readonly versions = new Map<string, number>();
  private readonly dirty = new AsyncLocalStorage<Set<string>>();
  public version(collection: string) { return this.versions.get(collection) ?? 0; }

  private changed(collection: string) {
    const pending = this.dirty.getStore();
    if (pending) pending.add(collection);
    else this.versions.set(collection, this.version(collection) + 1);
  }

  private transactionSession = new AsyncLocalStorage<ClientSession>();
  public get inTransaction() { return Boolean(this.transactionSession.getStore()); }

  public async withDatabase<T>(operation: (db: Db, session?: ClientSession) => Promise<T>): Promise<T> {
    return operation(await this.getDb(), this.transactionSession.getStore());
  }

  public async transaction<T>(operation: () => Promise<T>): Promise<T> {
    await this.getDb();
    const session = this.client!.startSession();
    try {
      const pending = new Set<string>();
      const result = await session.withTransaction(() =>
        this.dirty.run(pending, () => this.transactionSession.run(session, operation)));
      for (const name of pending) this.changed(name);
      return result;
    } finally {
      await session.endSession();
    }
  }

  private connectionUri: string;
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private isConnected: boolean = false;
  private connectPromise: Promise<boolean> | null = null;

  constructor(connectionUri: string) {
    this.connectionUri = (connectionUri || "").trim().replace(/^["']|["']$/g, "").trim();
  }

  public async connect(): Promise<boolean> {
    if (this.isConnected && this.client) return true;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = (async () => {
      try {
        if (!this.connectionUri || !this.connectionUri.startsWith("mongodb")) {
          console.warn("[MongoDatabaseDriver] Invalid or missing MongoDB connection URI");
          this.isConnected = false;
          return false;
        }

        const maxPoolSize = Number(process.env.MONGO_MAX_POOL_SIZE || 20);
        if (!Number.isSafeInteger(maxPoolSize) || maxPoolSize < 1) {
          throw new Error("MONGO_MAX_POOL_SIZE must be a positive integer.");
        }
        this.client = new MongoClient(this.connectionUri, {
          maxPoolSize,
          minPoolSize: 0,
          waitQueueTimeoutMS: 10000,
          connectTimeoutMS: 10000,
          serverSelectionTimeoutMS: 10000,
        });

        await this.client.connect();
        this.db = this.client.db();
        this.isConnected = true;
        console.log(`[MongoDatabaseDriver] Successfully connected to MongoDB Atlas (${this.db.databaseName})`);
        return true;
      } catch (err) {
        await this.client?.close().catch(() => undefined);
        this.client = null;
        this.db = null;
        console.error("[MongoDatabaseDriver] Connection error:", err);
        this.isConnected = false;
        return false;
      } finally {
        this.connectPromise = null;
      }
    })();

    return this.connectPromise;
  }

  public async disconnect(): Promise<void> {
    if (this.client) {
      await this.client.close();
      this.client = null;
      this.db = null;
    }
    this.isConnected = false;
  }

  private lastProbe?: { ok: boolean; latencyMs: number; checkedAt: string };

  public async ping(): Promise<{ ok: boolean; latencyMs: number }> {
    const start = performance.now();
    let ok = false;
    try {
      const db = await this.getDb();
      ok = (await db.command({ ping: 1 }, { timeoutMS: 5000 })).ok === 1;
    } catch { /* Report a failed probe without exposing connection details. */ }
    const latencyMs = Math.round((performance.now() - start) * 10) / 10;
    this.lastProbe = { ok, latencyMs, checkedAt: new Date().toISOString() };
    return { ok, latencyMs };
  }

  public getStatus(): DatabaseDriverStatus {
    return {
      name: this.name,
      dialect: this.dialect,
      connected: this.isConnected && this.lastProbe?.ok !== false,
      latencyMs: this.lastProbe?.latencyMs,
      uriProtocol: this.connectionUri.startsWith("mongodb+srv://") ? "mongodb+srv://" : "mongodb://",
      isFallback: false,
      lastChecked: this.lastProbe?.checkedAt,
    };
  }

  private async getDb(): Promise<Db> {
    if (!this.isConnected || !this.db) {
      await this.connect();
    }
    if (!this.db) {
      throw new Error("[MongoDatabaseDriver] Not connected to database");
    }
    return this.db;
  }

  // Combine only requests waiting for the same event-loop turn. Never reuse
  // completed auth reads, transaction snapshots or documents across callers.
  private readonly lookups = new WeakMap<Db, Map<string, Group>>();

  private batchLookup(db: Db, collection: string, key: string): Promise<Document[]> {
    const groups = this.lookups.get(db) ?? new Map<string, Group>();
    this.lookups.set(db, groups);
    let group = groups.get(collection);
    if (!group || group.has(key) || group.size >= 64) {
      const next: Group = new Map();
      groups.set(collection, next);
      group = next;
      setImmediate(() => {
        if (groups.get(collection) === next) groups.delete(collection);
        this.fetchGroup(db, collection, next).catch(error => {
          for (const request of next.values()) request.reject(error);
        });
      });
    }
    return new Promise((resolve, reject) => group.set(key, { resolve, reject }));
  }

  private async fetchGroup(db: Db, collection: string, group: Group) {
    const rows = db.collection<Document & { _id: string }>(collection);
    const keys = [...group.keys()];
    const terms = collection === "enrollments";
    const docs = await rows.find(terms ? { studentId: { $in: keys } } : { _id: { $in: keys } }).toArray();
    // The primary _id index is always available. Only consult the legacy id
    // field for missing records, even on installations without an id index.
    if (!terms) {
      const found = new Set(docs.filter(doc => !doc.id || doc.id === doc._id).map(doc => doc._id));
      const missing = keys.filter(key => !found.has(key));
      if (missing.length) docs.push(...await rows.find({ id: { $in: missing } }).toArray());
    }
    const results = new Map<string, Document[]>();
    for (const { _id, ...rest } of docs) {
      const key = terms ? rest.studentId : rest.id || _id;
      if (typeof key !== "string" || !group.has(key)) continue;
      const value = { id: rest.id || String(_id), ...rest };
      if (terms) {
        const list = results.get(key) ?? [];
        list.push(value);
        results.set(key, list);
      } else if (key === _id || !results.has(key)) {
        // Same primary-key precedence as get(), including legacy records.
        results.set(key, [value]);
      }
    }
    for (const [key, request] of group) request.resolve(results.get(key) ?? []);
  }

  public async get<T>(collection: string, id: string): Promise<T | null> {
    const db = await this.getDb();
    if (!this.inTransaction && typeof id === "string" && id &&
        ["sessions", "users", "students"].includes(collection)) {
      return ((await this.batchLookup(db, collection, id))[0] ?? null) as T | null;
    }
    const rows = db.collection<Document & { _id: string; id?: string }>(collection);
    const options = { session: this.transactionSession.getStore() };
    const primary = await rows.findOne({ _id: id }, options);
    const doc = primary && (!primary.id || primary.id === id) ? primary : await rows.findOne({ id }, options);
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return { id: rest.id || String(_id), ...rest } as T;
  }

  public async find<T>(collection: string, filter?: QueryFilter, options?: QueryOptions): Promise<T[]> {
    const db = await this.getDb();
    if (!this.inTransaction && collection === "enrollments" && !options &&
        typeof filter?.studentId === "string" && filter.studentId && Object.keys(filter).length === 1) {
      return await this.batchLookup(db, collection, filter.studentId) as T[];
    }
    let cursor = db.collection(collection).find(mongoQuery(filter), { session: this.transactionSession.getStore() });

    if (options?.exclude?.length) cursor = cursor.project(Object.fromEntries(options.exclude.map(key => [key, 0])));
    if (options?.sort) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sortObj: any = {};
      for (const [k, v] of Object.entries(options.sort)) {
        sortObj[k] = v === "desc" ? -1 : 1;
      }
      cursor = cursor.sort(sortObj);
    }

    if (options?.offset) {
      cursor = cursor.skip(options.offset);
    }
    if (options?.limit) {
      cursor = cursor.limit(options.limit);
    }

    const docs = await cursor.toArray();
    return docs.map((doc) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { _id, ...rest } = doc as any;
      return { id: rest.id || String(_id), ...rest } as T;
    });
  }

  public async count(collection: string, filter?: QueryFilter): Promise<number> {
    const db = await this.getDb();
    return db.collection(collection).countDocuments(mongoQuery(filter), {
      session: this.transactionSession.getStore(),
    });
  }

  public async upsert<T extends { id: string }>(collection: string, record: T): Promise<void> {
    const db = await this.getDb();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { _id, ...setFields } = record as any;
    const docId = record.id || (typeof _id === "string" ? _id : undefined);

    // Strip undefined keys so MongoDB does not write undefined/null values into sparse indexes
    for (const key of Object.keys(setFields)) {
      if (setFields[key] === undefined) {
        delete setFields[key];
      }
    }

    // Ensure id is set on every upsert and _id is only written on insert to avoid ImmutableField errors
    if (docId) {
      setFields.id = docId;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const updateDoc: Record<string, any> = { $set: setFields };
    if (docId) {
      updateDoc.$setOnInsert = { _id: docId };
    }

    const identity: Document = { id: docId };
    if (collection === "batches") {
      // A concurrent provisioner must never reparent a batch or reset its roster.
      if (!docId || !setFields.schoolId || !setFields.batchCode) throw Error("Missing batch identity");
      identity.schoolId = setFields.schoolId;
      identity.batchCode = setFields.batchCode;
      delete setFields.confirmedStudentsCount;
      updateDoc.$setOnInsert.confirmedStudentsCount = 0;
    }
    await db.collection(collection).updateOne(
      identity,
      updateDoc,
      { upsert: true, session: this.transactionSession.getStore() }
    );
    this.changed(collection);
  }

  public async update<T>(collection: string, id: string, partial: Partial<T>): Promise<void> {
    const db = await this.getDb();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { _id, ...setFields } = partial as any;

    // Strip undefined keys so MongoDB does not write undefined/null values into sparse indexes
    for (const key of Object.keys(setFields)) {
      if (setFields[key] === undefined) {
        delete setFields[key];
      }
    }

    await db.collection(collection).updateOne(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { $or: [{ id }, { _id: id as any }] } as any,
      { $set: setFields },
      { session: this.transactionSession.getStore() }
    );
    this.changed(collection);
  }

  public async delete(collection: string, id: string): Promise<boolean> {
    const db = await this.getDb();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await db.collection(collection).deleteOne({ $or: [{ id }, { _id: id as any }] } as any);
    this.changed(collection);
    return res.deletedCount > 0;
  }

  public async clear(collection?: string): Promise<void> {
    const db = await this.getDb();
    if (collection) {
      await db.collection(collection).deleteMany({});
      this.changed(collection);
    } else {
      const collections = await db.listCollections().toArray();
      for (const col of collections) {
        await db.collection(col.name).deleteMany({});
        this.changed(col.name);
      }
    }
  }
}
