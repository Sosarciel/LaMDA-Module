import { DBManager } from "@sosraciel-lamda/postgresql-manager";
import { ThreadModel, UserModel, UserDomain } from "@sosraciel-lamda/user-domain";
import { DBCache, DBCacheKH } from "@sosraciel-lamda/user-domain/dist/DBCache";
import { sleep } from "@zwa73/utils";
import { setupTestDb, teardownTestDb } from "./Util";
import type { TestUserDataExt } from "./Util";

describe("User-Domain 用户数据 测试", () => {
    let manager: DBManager;

    beforeAll(async () => {
        manager = await setupTestDb();
    }, 30000);

    afterAll(async () => {
        await teardownTestDb(manager);
    }, 30000);

    test("1. 应成功初始化 user_data 与 lamda_client_thread 表", async () => {
        const result = await manager.client.query(`
            SELECT table_name
            FROM information_schema.tables
            WHERE table_name IN ('user_data', 'lamda_client_thread')
            AND table_schema = 'public';
        `);
        expect(result.rowCount).toBe(2);
    });

    test("2. 应成功写入并读取用户数据", async () => {
        const userId = "udtest-basic";
        await UserDomain.insertUserData({
            data: { user_id: userId, light_data: { user_name: "张三" } },
        });

        const row = await UserDomain.getUserData(userId);
        expect(row).toBeDefined();
        expect(row?.data.user_id).toBe(userId);
        expect(row?.data.light_data?.user_name).toBe("张三");
    });

    test("3. 写入后应建立缓存, 且缓存与数据库一致", async () => {
        const userId = "udtest-cache";
        await UserDomain.insertUserData({
            data: { user_id: userId, light_data: { user_name: "缓存用户" } },
        });

        const cacheKey = DBCacheKH.getUserDataKey(userId);
        expect(DBCache.hasCache(cacheKey)).toBe(true);

        // data_hash 由代码层与数据库两侧独立算出, 必须一致
        const dbRes = await manager.client.query(
            `SELECT data->>'data_hash' AS h FROM user_data WHERE data->>'user_id' = $1;`, [userId]);
        expect(DBCache.peekCache(cacheKey)?.data.data_hash).toBe(dbRes.rows[0].h);
    });

    test("4. 显式 undefined 应真正删除该字段", async () => {
        const userId = "udtest-undef";
        await UserDomain.insertUserData({
            data: {
                user_id   : userId,
                light_data: { user_name: "待删除", in_private_chat: true },
            },
        });

        const ud = await UserModel.loadOrCreate(userId);
        expect(ud.getInPrivateChat()).toBe(true);

        await ud.updateData({ in_private_chat: undefined });
        await sleep(100);

        const after = await manager.client.query(
            `SELECT data FROM user_data WHERE data->>'user_id' = $1;`, [userId]);
        expect("in_private_chat" in (after.rows[0].data.light_data ?? {})).toBe(false);
        expect(after.rows[0].data.light_data.user_name).toBe("待删除");
    });

    test("5. UserModel.loadOrCreate 应能创建并读取实体", async () => {
        const userId = "udtest-entity";
        const ud = await UserModel.loadOrCreate(userId);

        expect(ud.getUserId()).toBe(userId);
        expect(ud.getUserName()).toBeUndefined();

        await ud.updateData({ user_name: "实体用户" });
        const again = await UserModel.loadOrCreate(userId);
        expect(again.getUserName()).toBe("实体用户");
    });

    test("6. default_chat_param 应落在 heavy_data 并可由 getDefaultChatParam 读回", async () => {
        const userId = "udtest-params";
        const ud = await UserModel.loadOrCreate(userId);

        await ud.updateData({ default_chat_param: { model_name: "GPT4Chat", max_hist_length: 20, preferred_account: ["Eylink4"] } });

        const again = await UserModel.loadOrCreate(userId);
        expect(again.getDefaultChatParam()).toEqual({
            model_name: "GPT4Chat",
            max_hist_length: 20,
            preferred_account: ["Eylink4"],
        });

        const db = await manager.client.query(
            `SELECT data FROM user_data WHERE data->>'user_id' = $1;`, [userId]);
        expect(db.rows[0].data.heavy_data.default_chat_param).toBeDefined();
        expect(db.rows[0].data.light_data?.default_chat_param).toBeUndefined();
    });

    test("7. 扩展字段应分别落在 light_data 与 heavy_data", async () => {
        const userId = "udtest-ext";
        const ud = await UserModel.loadOrCreate<TestUserDataExt>(userId);

        await ud.updateData({ light_data: { test_light: "L" }, heavy_data: { test_heavy: 7 } });

        const again = await UserModel.loadOrCreate<TestUserDataExt>(userId);
        expect(again.getLightField("test_light")).toBe("L");
        expect(again.getHeavyField("test_heavy")).toBe(7);
    });

    test("8. 外部SQL 改动后缓存应同步", async () => {
        const userId = "udtest-sync";
        await UserDomain.insertUserData({
            data: { user_id: userId, light_data: { user_name: "同步前" } },
        });
        const cacheKey = DBCacheKH.getUserDataKey(userId);
        expect(DBCache.peekCache(cacheKey)?.data.light_data?.user_name).toBe("同步前");

        await manager.client.query(
            `UPDATE user_data SET data = jsonb_set(data,'{light_data,user_name}',to_jsonb('同步后'::text),true)
             WHERE data->>'user_id' = $1;`, [userId]);
        await sleep(1200);

        expect(DBCache.peekCache(cacheKey)?.data.light_data?.user_name).toBe("同步后");
    });

    test("9. 删除后缓存应被移除", async () => {
        const userId = "udtest-del";
        await UserDomain.insertUserData({
            data: { user_id: userId, light_data: { user_name: "待删除行" } },
        });
        const cacheKey = DBCacheKH.getUserDataKey(userId);
        expect(DBCache.hasCache(cacheKey)).toBe(true);

        await manager.client.query(`DELETE FROM user_data WHERE data->>'user_id' = $1;`, [userId]);
        await sleep(1200);

        expect(DBCache.hasCache(cacheKey)).toBe(false);
    });

    test("10. ThreadModel 应能创建并分轻/重字段更新", async () => {
        const threadId = "thread:udtest-thread";
        const thread = await ThreadModel.loadOrCreate(threadId);
        expect(thread.getThreadId()).toBe(threadId);

        await thread.updateData({
            anchor_id         : "anchor|thread_id:thread:udtest-thread|char_id:Akaset",
            title             : "测试标题",
            default_chat_param: "n=1\nmax_tokens=100",
        });

        const loaded = await ThreadModel.load(threadId);
        expect(loaded?.getAnchorId()).toBe("anchor|thread_id:thread:udtest-thread|char_id:Akaset");
        expect(loaded?.getTitle()).toBe("测试标题");
        expect(loaded?.getDefaultChatParam()).toBe("n=1\nmax_tokens=100");

        const db = await manager.client.query(
            `SELECT data FROM lamda_client_thread WHERE data->>'thread_id' = $1;`, [threadId]);
        expect(db.rows[0].data.light_data.anchor_id).toBeDefined();
        expect(db.rows[0].data.light_data.title).toBe("测试标题");
        expect(db.rows[0].data.light_data.default_chat_param).toBeUndefined();
        expect(db.rows[0].data.heavy_data.default_chat_param).toBe("n=1\nmax_tokens=100");
    });

    test("11. ThreadModel 应支持列出与删除", async () => {
        const threadId = "thread:udtest-list";
        const thread = await ThreadModel.loadOrCreate(threadId);
        await thread.updateData({ title: "列表项" });

        const list = await ThreadModel.loadList();
        expect(list.some((v) => v.getThreadId() === threadId)).toBe(true);

        await ThreadModel.delete(threadId);
        await sleep(100);
        expect(await ThreadModel.load(threadId)).toBeUndefined();
        expect(DBCache.hasCache(DBCacheKH.getThreadKey(threadId))).toBe(false);
    });

    test("12. 触发器命名应符合 trg__<表名>__ 规范且无旧共用 after 残留", async () => {
        const result = await manager.client.query(`
            SELECT c.relname AS table_name, t.tgname AS trigger_name
            FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public'
              AND c.relname IN ('user_data', 'lamda_client_thread')
              AND NOT t.tgisinternal
            ORDER BY c.relname, t.tgname;
        `);
        const names = result.rows.map((row) => `${row.table_name}:${row.trigger_name}`);
        expect(names).toEqual([
            "lamda_client_thread:trg__common__before_insert_or_update",
            "lamda_client_thread:trg__lamda_client_thread__after_delete_or_insert_or_update",
            "lamda_client_thread:trg__lamda_client_thread__before_insert_or_update",
            "user_data:trg__common__before_insert_or_update",
            "user_data:trg__user_data__after_delete_or_insert_or_update",
            "user_data:trg__user_data__before_insert_or_update",
        ]);
    });
});
