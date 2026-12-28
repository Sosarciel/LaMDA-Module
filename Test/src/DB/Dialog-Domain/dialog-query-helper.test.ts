import { DBManager } from "@sosraciel-lamda/postgresql-manager";
import { DialogStore } from "@sosraciel-lamda/dialog-store";
import { DialogQueryHelper, FirstModel, MessageModel } from "@sosraciel-lamda/dialog-domain";
import { createTestConversation, setupTestDb, teardownTestDb } from "./Util";

describe("Dialog-Domain DialogQueryHelper 测试", () => {
    let manager: DBManager;

    beforeAll(async () => {
        manager = await setupTestDb();
    }, 30000);

    afterAll(async () => {
        await teardownTestDb(manager);
    }, 30000);

    /**创建一条带父链的对话: root -> child -> grand, 另建兄弟节点 sibling
     * @returns 测试对话与消息模型
     */
    const createSearchTree = async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);

        const root = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "needle root",
        });
        const child = await MessageModel.create({
            conversation_id: convId,
            parent_message_id: root.getMessageId(),
            sender_id: "char",
            sender_type: "char",
            content: "child no hit",
        });
        const grandChild = await MessageModel.create({
            conversation_id: convId,
            parent_message_id: child.getMessageId(),
            sender_id: "user",
            sender_type: "user",
            content: "needle grand",
        });
        const sibling = await MessageModel.create({
            conversation_id: convId,
            parent_message_id: root.getMessageId(),
            sender_id: "char",
            sender_type: "char",
            content: "needle sibling",
        });
        return { convId, root, child, grandChild, sibling };
    };

    test("1. searchMessageId 应返回命中 id 与查询产出的片段并按写入时间倒序", async () => {
        const { convId, root, grandChild, sibling } = await createSearchTree();

        const all = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "all",
            limit: 10,
        });
        expect(all.total).toBe(3);
        expect(all.hitList.map((hit) => hit.messageId)).toEqual([
            sibling.getMessageId(),
            grandChild.getMessageId(),
            root.getMessageId(),
        ]);
        expect(all.hitList[0].snippet).toBe("needle sibling");

        // limit 只截断返回列表 不影响 total
        const limited = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "all",
            limit: 2,
        });
        expect(limited.total).toBe(3);
        expect(limited.hitList.map((hit) => hit.messageId)).toEqual([
            sibling.getMessageId(),
            grandChild.getMessageId(),
        ]);

        // offset 用于分页, 不改变命中总数
        const paged = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "all",
            limit: 2,
            offset: 1,
        });
        expect(paged.total).toBe(3);
        expect(paged.hitList.map((hit) => hit.messageId)).toEqual([
            grandChild.getMessageId(),
            root.getMessageId(),
        ]);

        // 大小写不敏感
        const upper = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "NEEDLE",
            scope: "all",
            limit: 10,
        });
        expect(upper).toEqual(all);

        // 无命中
        const none = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "no-such-keyword",
            scope: "all",
            limit: 10,
        });
        expect(none).toEqual({ total: 0, hitList: [] });
    });

    test("2. searchMessageId 应按路径搜索并支持锚点、深度上限与对话隔离", async () => {
        const { convId, root, child, grandChild, sibling } = await createSearchTree();
        const otherConv = createTestConversation();
        await DialogStore.setConversation(otherConv);
        await MessageModel.create({
            conversation_id: otherConv.data.conversation_id,
            sender_id: "user",
            sender_type: "user",
            content: "needle other conv",
        });

        // 指定 anchorMsgId 时只搜索该消息向上回溯路径, 不命中兄弟分支
        const path = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "path",
            anchorMsgId: grandChild.getMessageId(),
            limit: 10,
        });
        expect(path.total).toBe(2);
        expect(path.hitList.map((hit) => hit.messageId)).toEqual([
            grandChild.getMessageId(),
            root.getMessageId(),
        ]);

        const pathFromChild = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "path",
            anchorMsgId: child.getMessageId(),
            limit: 10,
        });
        expect(pathFromChild.total).toBe(1);
        expect(pathFromChild.hitList.map((hit) => hit.messageId)).toEqual([root.getMessageId()]);

        const pathFromRoot = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "path",
            anchorMsgId: root.getMessageId(),
            limit: 10,
        });
        expect(pathFromRoot.total).toBe(1);
        expect(pathFromRoot.hitList.map((hit) => hit.messageId)).toEqual([root.getMessageId()]);

        // 路径搜索分页
        const pathPaged = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "path",
            anchorMsgId: grandChild.getMessageId(),
            limit: 1,
            offset: 1,
        });
        expect(pathPaged.total).toBe(2);
        expect(pathPaged.hitList.map((hit) => hit.messageId)).toEqual([root.getMessageId()]);

        // 路径深度上限: 1 表示只回溯到父节点(含锚点共 2 层)
        const depthLimited = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "path",
            anchorMsgId: grandChild.getMessageId(),
            limit: 10,
            depthLimit: 1,
        });
        expect(depthLimited.total).toBe(1);
        expect(depthLimited.hitList.map((hit) => hit.messageId)).toEqual([grandChild.getMessageId()]);

        // 锚点不存在或为空时不返回命中
        const unknownAnchor = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "path",
            anchorMsgId: "not-exist",
            limit: 10,
        });
        expect(unknownAnchor).toEqual({ total: 0, hitList: [] });

        const emptyAnchor = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "path",
            anchorMsgId: "",
            limit: 10,
        });
        expect(emptyAnchor).toEqual({ total: 0, hitList: [] });

        // 对话隔离
        const otherResult = await DialogQueryHelper.searchMessageId({
            convId: otherConv.data.conversation_id,
            keyword: "needle",
            scope: "all",
            limit: 10,
        });
        expect(otherResult.total).toBe(1);
        expect(otherResult.hitList).toHaveLength(1);
        expect(otherResult.hitList[0].messageId).not.toBe(grandChild.getMessageId());
        expect(otherResult.hitList[0].messageId).not.toBe(sibling.getMessageId());
    });

    test("3. searchMessageId 应把关键词中的 %、_ 与反斜杠当作字面字符处理", async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);

        const addMessage = async (content: string) => {
            const model = await MessageModel.create({
                conversation_id: convId,
                sender_id: "char",
                sender_type: "char",
                content,
            });
            return model.getMessageId();
        };

        const percentId = await addMessage("percent 100% sure");
        const underscoreId = await addMessage("score_100");
        await addMessage("scoreX100");
        await addMessage("scoreX100 other");
        const backslashId = await addMessage("path C:\\temp\\file");

        const percentResult = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "%",
            scope: "all",
            limit: 10,
        });
        expect(percentResult.total).toBe(1);
        expect(percentResult.hitList.map((hit) => hit.messageId)).toEqual([percentId]);

        const underscoreResult = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "_",
            scope: "all",
            limit: 10,
        });
        expect(underscoreResult.total).toBe(1);
        expect(underscoreResult.hitList.map((hit) => hit.messageId)).toEqual([underscoreId]);

        const backslashResult = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "\\",
            scope: "all",
            limit: 10,
        });
        expect(backslashResult.total).toBe(1);
        expect(backslashResult.hitList.map((hit) => hit.messageId)).toEqual([backslashId]);
    });

    test("4. searchMessageId 应在 SQL 阶段截断片段长度, searchMessageModel 再附上模型", async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);

        const longMessage = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: `${"前".repeat(80)}needle${"后".repeat(200)}`,
        });
        const shortMessage = await MessageModel.create({
            conversation_id: convId,
            sender_id: "char",
            sender_type: "char",
            content: "needle short",
        });

        const idResult = await DialogQueryHelper.searchMessageId({
            convId: convId,
            keyword: "needle",
            scope: "all",
            limit: 10,
        });
        expect(idResult.total).toBe(2);
        expect(idResult.hitList.map((hit) => hit.messageId)).toEqual([
            shortMessage.getMessageId(),
            longMessage.getMessageId(),
        ]);
        for (const hit of idResult.hitList) {
            expect(hit.snippet.length).toBeLessThanOrEqual(102);
            expect(hit.snippet).toContain("needle");
        }
        expect(idResult.hitList[0].snippet).toBe("needle short");
        expect(idResult.hitList[1].snippet.startsWith("…")).toBe(true);
        expect(idResult.hitList[1].snippet.endsWith("…")).toBe(true);

        const modelResult = await DialogQueryHelper.searchMessageModel({
            convId: convId,
            keyword: "needle",
            scope: "all",
            limit: 10,
        });
        expect(modelResult.total).toBe(2);
        expect(modelResult.hitList.map((hit) => hit.messageId)).toEqual(
            idResult.hitList.map((hit) => hit.messageId),
        );
        for (const hit of modelResult.hitList) {
            expect(hit.message).toBeInstanceOf(MessageModel);
            expect(hit.message.getMessageId()).toBe(hit.messageId);
        }
        expect(modelResult.hitList.map((hit) => hit.snippet)).toEqual(
            idResult.hitList.map((hit) => hit.snippet),
        );
    });

    test("5. loadThreadBlock 应返回旧到新的纵向区块模型与 hasMore", async () => {
        const { convId, root, child, grandChild } = await createSearchTree();

        const full = await DialogQueryHelper.loadThreadBlock({
            convId: convId,
            messageId: grandChild.getMessageId(),
            limit: 10,
        });
        expect(full.convId).toBe(convId);
        expect(full.messageList.map((m) => m.getMessageId())).toEqual([
            root.getMessageId(),
            child.getMessageId(),
            grandChild.getMessageId(),
        ]);
        expect(full.info).toEqual({});
        expect(full.hasMore).toBe(false);

        // limit 截断后最旧那条仍有父节点, 说明还有更早的主干未加载
        const partial = await DialogQueryHelper.loadThreadBlock({
            convId: convId,
            messageId: grandChild.getMessageId(),
            limit: 2,
        });
        expect(partial.messageList.map((m) => m.getMessageId())).toEqual([
            child.getMessageId(),
            grandChild.getMessageId(),
        ]);
        expect(partial.hasMore).toBe(true);

        // 路径根消息的区块没有更早主干
        const rootOnly = await DialogQueryHelper.loadThreadBlock({
            convId: convId,
            messageId: root.getMessageId(),
            limit: 10,
        });
        expect(rootOnly.messageList.map((m) => m.getMessageId())).toEqual([root.getMessageId()]);
        expect(rootOnly.hasMore).toBe(false);
    });

    test("6. loadChildrenBlock 应以游标为中心取兄弟并在边界钳制", async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);

        const root = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "root",
        });
        const children: MessageModel[] = [];
        for (const n of [1, 2, 3]) {
            children.push(await MessageModel.create({
                conversation_id: convId,
                parent_message_id: root.getMessageId(),
                sender_id: "char",
                sender_type: "char",
                content: `child ${n}`,
            }));
        }
        const ids = children.map((child) => child.getMessageId());

        const middle = await DialogQueryHelper.loadChildrenBlock({
            convId: convId,
            parentId: root.getMessageId(),
            index: 1,
            limit: 2,
        });
        expect(middle.parentId).toBe(root.getMessageId());
        expect(middle.total).toBe(3);
        expect(middle.index).toBe(1);
        expect(middle.start).toBe(0);
        expect(middle.messageList.map((m) => m.getMessageId())).toEqual([ids[0], ids[1]]);
        expect(middle.info).toEqual({
            [ids[0]]: { index: 0, total: 3 },
            [ids[1]]: { index: 1, total: 3 },
        });

        // 靠近末尾时贴 total-limit
        const tail = await DialogQueryHelper.loadChildrenBlock({
            convId: convId,
            parentId: root.getMessageId(),
            index: 2,
            limit: 2,
        });
        expect(tail.start).toBe(1);
        expect(tail.messageList.map((m) => m.getMessageId())).toEqual([ids[1], ids[2]]);
        expect(tail.info).toEqual({
            [ids[1]]: { index: 1, total: 3 },
            [ids[2]]: { index: 2, total: 3 },
        });

        // 没有子节点时返回空区块
        const empty = await DialogQueryHelper.loadChildrenBlock({
            convId: convId,
            parentId: children[0].getMessageId(),
            index: 0,
            limit: 2,
        });
        expect(empty).toEqual({
            parentId: children[0].getMessageId(),
            total: 0,
            index: 0,
            start: 0,
            messageList: [],
            info: {},
        });
    });

    test("7. loadMessageBranchInfo 应返回分支下标与总数", async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);

        const root = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "root",
        });
        const children: MessageModel[] = [];
        for (const n of [1, 2, 3]) {
            children.push(await MessageModel.create({
                conversation_id: convId,
                parent_message_id: root.getMessageId(),
                sender_id: "char",
                sender_type: "char",
                content: `child ${n}`,
            }));
        }

        const middle = await DialogQueryHelper.loadMessageBranchInfo({
            convId: convId,
            messageId: root.getMessageId(),
            nextMessageId: children[1].getMessageId(),
        });
        expect(middle).toEqual({ index: 1, total: 3 });

        const first = await DialogQueryHelper.loadMessageBranchInfo({
            convId: convId,
            messageId: root.getMessageId(),
            nextMessageId: children[0].getMessageId(),
        });
        expect(first).toEqual({ index: 0, total: 3 });

        const noNext = await DialogQueryHelper.loadMessageBranchInfo({
            convId: convId,
            messageId: root.getMessageId(),
        });
        expect(noNext).toEqual({ total: 3 });

        const unknownNext = await DialogQueryHelper.loadMessageBranchInfo({
            convId: convId,
            messageId: root.getMessageId(),
            nextMessageId: "not-exist",
        });
        expect(unknownNext).toEqual({ index: 0, total: 3 });

        const leaf = await DialogQueryHelper.loadMessageBranchInfo({
            convId: convId,
            messageId: children[0].getMessageId(),
        });
        expect(leaf).toEqual({ total: 0 });
    });

    test("8. 首条虚拟消息的分支查询应按根消息层处理", async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);
        const firstMessageId = `${convId}_first_message`;

        const rootA = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "root A",
        });
        const rootB = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "root B",
        });

        const children = await DialogQueryHelper.loadChildrenBlock({
            convId: convId,
            parentId: firstMessageId,
            index: 1,
            limit: 10,
        });
        expect(children.parentId).toBe(firstMessageId);
        expect(children.total).toBe(2);
        expect(children.messageList.map((m) => m.getMessageId())).toEqual([
            rootA.getMessageId(),
            rootB.getMessageId(),
        ]);
        expect(children.info).toEqual({
            [rootA.getMessageId()]: { index: 0, total: 2 },
            [rootB.getMessageId()]: { index: 1, total: 2 },
        });
        expect(FirstModel.isFirstMessageId(convId, firstMessageId)).toBe(true);
        expect(FirstModel.isFirstMessageId(convId, rootA.getMessageId())).toBe(false);

        const branchInfo = await DialogQueryHelper.loadMessageBranchInfo({
            convId: convId,
            messageId: firstMessageId,
            nextMessageId: rootB.getMessageId(),
        });
        expect(branchInfo).toEqual({ index: 1, total: 2 });
    });
});
