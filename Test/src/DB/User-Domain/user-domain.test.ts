import { DBManager } from "@sosraciel-lamda/postgresql-manager";
import { DBCache, DBCacheKH, LamdaClientThreadModel, UserModel, UserDataStore } from "@sosraciel-lamda/user-domain";
import type { LamdaClientThreadModelExt, LamdaClientThreadStruct, UserDataStruct, UserModelExt } from "@sosraciel-lamda/user-domain";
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
            AND table_schema = 'user_domain';
        `);
        expect(result.rowCount).toBe(2);
    });

    test("2. 应成功写入并读取用户数据", async () => {
        const userId = "udtest-basic";
        await UserDataStore.insertUserData<UserModelExt>({
            data: { user_id: userId, light_data: { user_name: "张三" } },
        });

        const row = await UserDataStore.getUserData<UserModelExt>(userId);
        expect(row).toBeDefined();
        expect(row?.data.user_id).toBe(userId);
        expect(row?.data.light_data?.user_name).toBe("张三");
    });

    test("2-1. 用户密码存于重数据且可通过 load 读取", async () => {
        const userId = "udtest-password";
        expect(await UserModel.load(userId)).toBeUndefined();
        const ud = await UserModel.loadOrCreate(userId);
        await ud.updateData({ user_name: userId, password: "secret" });

        const loaded = await UserModel.load(userId);
        expect(loaded?.getUserName()).toBe(userId);
        expect(loaded?.getPassword()).toBe("secret");
        const db = await manager.client.query(
            `SELECT data FROM user_domain.user_data WHERE data->>'user_id' = $1;`, [userId]);
        expect(db.rows[0].data.light_data.user_name).toBe(userId);
        expect(db.rows[0].data.heavy_data.password).toBe("secret");
    });

    test("3. 写入后应建立缓存, 且缓存与数据库一致", async () => {
        const userId = "udtest-cache";
        await UserDataStore.insertUserData<UserModelExt>({
            data: { user_id: userId, light_data: { user_name: "缓存用户" } },
        });

        const cacheKey = DBCacheKH.getUserDataKey(userId);
        expect(DBCache.hasCache(cacheKey)).toBe(true);

        // data_hash 由代码层与数据库两侧独立算出, 必须一致
        const dbRes = await manager.client.query(
            `SELECT data->>'data_hash' AS h FROM user_domain.user_data WHERE data->>'user_id' = $1;`, [userId]);
        expect(DBCache.peekCache(cacheKey)?.data.data_hash).toBe(dbRes.rows[0].h);
    });

    test("4. 显式 undefined 应真正删除该字段", async () => {
        const userId = "udtest-undef";
        await UserDataStore.insertUserData<UserModelExt>({
            data: {
                user_id   : userId,
                light_data: { user_name: "待删除" },
                heavy_data: { default_chat_param: { model_name: "GPT4Chat" } },
            },
        });

        const ud = await UserModel.loadOrCreate(userId);
        expect(ud.getUserName()).toBe("待删除");

        await ud.updateData({ user_name: undefined });
        await sleep(100);

        const after = await manager.client.query(
            `SELECT data FROM user_domain.user_data WHERE data->>'user_id' = $1;`, [userId]);
        expect("user_name" in (after.rows[0].data.light_data ?? {})).toBe(false);
        expect(after.rows[0].data.heavy_data.default_chat_param).toEqual({ model_name: "GPT4Chat" });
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
            `SELECT data FROM user_domain.user_data WHERE data->>'user_id' = $1;`, [userId]);
        expect(db.rows[0].data.heavy_data.default_chat_param).toBeDefined();
        expect(db.rows[0].data.light_data?.default_chat_param).toBeUndefined();
    });

    test("7. 扩展字段应分别落在 light_data 与 heavy_data", async () => {
        const userId = "udtest-ext";
        await UserDataStore.insertUserData<TestUserDataExt>({
            data: {
                user_id   : userId,
                light_data: { test_light: "L" },
                heavy_data: { test_heavy: 7 },
            },
        });

        const again = await UserDataStore.getUserData<TestUserDataExt>(userId);
        expect(again?.data.light_data?.test_light).toBe("L");
        expect(again?.data.heavy_data?.test_heavy).toBe(7);
    });

    test("8. 外部SQL 改动后缓存应同步", async () => {
        const userId = "udtest-sync";
        await UserDataStore.insertUserData<UserModelExt>({
            data: { user_id: userId, light_data: { user_name: "同步前" } },
        });
        const cacheKey = DBCacheKH.getUserDataKey(userId);
        expect((DBCache.peekCache(cacheKey) as UserDataStruct<UserModelExt> | undefined)?.data.light_data?.user_name).toBe("同步前");

        await manager.client.query(
            `UPDATE user_domain.user_data SET data = jsonb_set(data,'{light_data,user_name}',to_jsonb('同步后'::text),true)
             WHERE data->>'user_id' = $1;`, [userId]);
        await sleep(1200);

        expect((DBCache.peekCache(cacheKey) as UserDataStruct<UserModelExt> | undefined)?.data.light_data?.user_name).toBe("同步后");
    });

    test("9. 删除后缓存应被移除", async () => {
        const userId = "udtest-del";
        await UserDataStore.insertUserData<UserModelExt>({
            data: { user_id: userId, light_data: { user_name: "待删除行" } },
        });
        const cacheKey = DBCacheKH.getUserDataKey(userId);
        expect(DBCache.hasCache(cacheKey)).toBe(true);

        await manager.client.query(`DELETE FROM user_domain.user_data WHERE data->>'user_id' = $1;`, [userId]);
        await sleep(1200);

        expect(DBCache.hasCache(cacheKey)).toBe(false);
    });

    test("10. LamdaClientThreadModel 应能创建并分轻/重字段更新", async () => {
        const threadId = "thread:udtest-thread";
        const thread = await LamdaClientThreadModel.loadOrCreate(threadId);
        expect(thread.getThreadId()).toBe(threadId);

        await thread.updateData({
            anchor_id         : "anchor|thread_id:thread:udtest-thread|char_id:Akaset",
            char_id           : "Akaset",
            title             : "测试标题",
            default_chat_param: "n=1\nmax_tokens=100",
        });

        const loaded = await LamdaClientThreadModel.load(threadId);
        expect(loaded?.getAnchorId()).toBe("anchor|thread_id:thread:udtest-thread|char_id:Akaset");
        expect(loaded?.getCharId()).toBe("Akaset");
        expect(loaded?.getTitle()).toBe("测试标题");
        expect(loaded?.getDefaultChatParam()).toBe("n=1\nmax_tokens=100");

        const db = await manager.client.query(
            `SELECT data FROM user_domain.lamda_client_thread WHERE data->>'thread_id' = $1;`, [threadId]);
        expect(db.rows[0].data.light_data.anchor_id).toBeDefined();
        expect(db.rows[0].data.light_data.char_id).toBe("Akaset");
        expect(db.rows[0].data.light_data.title).toBe("测试标题");
        expect(db.rows[0].data.light_data.default_chat_param).toBeUndefined();
        expect(db.rows[0].data.heavy_data.default_chat_param).toBe("n=1\nmax_tokens=100");
    });

    test("11. LamdaClientThreadModel 应支持列出与删除", async () => {
        const threadId = "thread:udtest-list";
        const thread = await LamdaClientThreadModel.loadOrCreate(threadId);
        await thread.updateData({ title: "列表项" });

        const list = await LamdaClientThreadModel.loadList();
        expect(list.some((v) => v.getThreadId() === threadId)).toBe(true);

        expect(await LamdaClientThreadModel.delete(threadId)).toBe(true);
        await sleep(100);
        expect(await LamdaClientThreadModel.load(threadId)).toBeUndefined();
        expect(DBCache.hasCache(DBCacheKH.getLamdaClientThreadKey(threadId))).toBe(false);
        // 重复删除应返回 false 而不是抛错
        expect(await LamdaClientThreadModel.delete(threadId)).toBe(false);
    });

    test("12. 触发器命名应符合 trg__<表名>__ 规范", async () => {
        const result = await manager.client.query(`
            SELECT c.relname AS table_name, t.tgname AS trigger_name
            FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'user_domain'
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

    test("13. 缓存应同步 created_at/updated_at 时间戳", async () => {
        const userId = "udtest-ts";
        await UserDataStore.insertUserData<UserModelExt>({
            data: { user_id: userId, light_data: { user_name: "时间戳前" } },
        });
        const userKey = DBCacheKH.getUserDataKey(userId);
        await sleep(1200);
        const firstUserCache = DBCache.peekCache(userKey) as UserDataStruct<UserModelExt> | undefined;
        expect(firstUserCache?.data.created_at).toBeTruthy();
        expect(firstUserCache?.data.updated_at).toBeTruthy();
        const firstUserUpdated = firstUserCache?.data.updated_at;

        await sleep(50);
        const ud = await UserModel.loadOrCreate(userId);
        await ud.updateData({ user_name: "时间戳后" });
        await sleep(1200);
        const userCache = DBCache.peekCache(userKey) as UserDataStruct<UserModelExt> | undefined;
        expect(userCache?.data.updated_at).toBeTruthy();
        expect(userCache?.data.updated_at).not.toBe(firstUserUpdated);

        const threadId = "thread:udtest-ts";
        const thread = await LamdaClientThreadModel.loadOrCreate(threadId);
        await thread.updateData({ title: "时间戳线程" });
        const threadKey = DBCacheKH.getLamdaClientThreadKey(threadId);
        await sleep(1200);
        const firstThreadCache = DBCache.peekCache(threadKey) as LamdaClientThreadStruct<LamdaClientThreadModelExt> | undefined;
        expect(firstThreadCache?.data.created_at).toBeTruthy();
        expect(firstThreadCache?.data.updated_at).toBeTruthy();
        const firstThreadUpdated = firstThreadCache?.data.updated_at;

        await sleep(50);
        await thread.updateData({ default_chat_param: "n=7" });
        await sleep(1200);
        const threadCache = DBCache.peekCache(threadKey) as LamdaClientThreadStruct<LamdaClientThreadModelExt> | undefined;
        expect(threadCache?.data.updated_at).toBeTruthy();
        expect(threadCache?.data.updated_at).not.toBe(firstThreadUpdated);
    }, 15000);

    test("14. 仅含 undefined 值的 light_data/heavy_data 段应按空段与数据库触发器保持一致", async () => {
        const cases = [
            { userId: "udtest-undef-section-light", data: { user_id: "udtest-undef-section-light", light_data: { user_name: undefined } } },
            { userId: "udtest-undef-section-heavy", data: { user_id: "udtest-undef-section-heavy", heavy_data: { default_chat_param: undefined } } },
        ];
        for (const item of cases) {
            await UserDataStore.insertUserData<UserModelExt>({ data: item.data } as unknown as UserDataStruct<UserModelExt>);
            const dbRes = await manager.client.query(
                `SELECT data->>'data_hash' AS h, data FROM user_domain.user_data WHERE data->>'user_id' = $1;`, [item.userId]);
            const row = dbRes.rows[0];
            expect(row).toBeDefined();
            expect(row.data.light_data).toBeUndefined();
            expect(row.data.heavy_data).toBeUndefined();
            const cacheKey = DBCacheKH.getUserDataKey(item.userId);
            expect(DBCache.peekCache(cacheKey)?.data.data_hash).toBe(row.h);
        }
    });

    test("15. Model 引用应稳定共享缓存行, 更新后仍能接收缓存原地变更", async () => {
        const userId = "udtest-ref-stable";
        const user = await UserModel.loadOrCreate(userId);
        await user.updateData({ user_name: "本地更新" });
        expect(user.getUserName()).toBe("本地更新");

        // 外部SQL 触发缓存原地更新, 已有 Model 引用应看到新值
        await manager.client.query(
            `UPDATE user_domain.user_data SET data = jsonb_set(data,'{light_data,user_name}',to_jsonb('外部更新'::text),true)
             WHERE data->>'user_id' = $1;`, [userId]);
        await sleep(1200);
        expect(user.getUserName()).toBe("外部更新");

        const threadId = "thread:udtest-ref-stable";
        const thread = await LamdaClientThreadModel.loadOrCreate(threadId);
        await thread.updateData({ title: "本地标题" });
        expect(thread.getTitle()).toBe("本地标题");

        await manager.client.query(
            `UPDATE user_domain.lamda_client_thread SET data = jsonb_set(data,'{light_data,title}',to_jsonb('外部标题'::text),true)
             WHERE data->>'thread_id' = $1;`, [threadId]);
        await sleep(1200);
        expect(thread.getTitle()).toBe("外部标题");

        // 列表查询应返回缓存中的同一行对象
        const threadRow = await UserDataStore.getLamdaClientThread<LamdaClientThreadModelExt>(threadId);
        const listRows = await UserDataStore.getLamdaClientThreadList<LamdaClientThreadModelExt>();
        expect(listRows.find((v) => v.data.thread_id === threadId)).toBe(threadRow);
    }, 15000);

    test("16. 活跃 thread id 列表应持久化在 user_data.heavy_data", async () => {
        const userId = "udtest-active-thread-list";
        const user = await UserModel.loadOrCreate(userId);
        await user.setActiveThreadIdList(["thread:a", "thread:b"]);
        expect(user.getActiveThreadIdList()).toEqual(["thread:a", "thread:b"]);

        const again = await UserModel.loadOrCreate(userId);
        expect(again.getActiveThreadIdList()).toEqual(["thread:a", "thread:b"]);
        const dbRes = await manager.client.query(
            `SELECT data FROM user_domain.user_data WHERE data->>'user_id' = $1;`, [userId]);
        expect(dbRes.rows[0].data.heavy_data.active_thread_id_list).toEqual(["thread:a", "thread:b"]);
    });

    test("17. 操作频道函数应返回 user_domain_operation", async () => {
        const result = await manager.client.query(`SELECT user_domain.get_operation_channel_name() AS channel;`);
        expect(result.rows[0].channel).toBe("user_domain_operation");
    });

    test("18. UserModel.delete 应删除用户数据并清理缓存", async () => {
        const userId = "udtest-model-del";
        const user = await UserModel.loadOrCreate(userId);
        await user.updateData({ user_name: "待删除模型" });
        const cacheKey = DBCacheKH.getUserDataKey(userId);
        expect(DBCache.hasCache(cacheKey)).toBe(true);

        expect(await UserModel.delete(userId)).toBe(true);
        expect(await UserDataStore.getUserData(userId)).toBeUndefined();
        expect(DBCache.hasCache(cacheKey)).toBe(false);
        // 重复删除应返回 false 而不是抛错
        expect(await UserDataStore.deleteUserData(userId)).toBe(false);
    });
});
