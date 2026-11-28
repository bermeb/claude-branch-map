import { BranchMeta, BranchMetaMap } from '../types/interfaces';

const storageKey = (conversationId: string) => `branchmap:${conversationId}`;

export const loadBranchMeta = async (conversationId: string): Promise<BranchMetaMap> => {
  const result = await chrome.storage.local.get(storageKey(conversationId));
  return (result[storageKey(conversationId)] as BranchMetaMap) || {};
};

let writeQueue: Promise<unknown> = Promise.resolve();

export const saveBranchMeta = (
  conversationId: string,
  nodeId: string,
  patch: Partial<BranchMeta>
): Promise<BranchMetaMap> => {
  const run = writeQueue.then(() => writeBranchMeta(conversationId, nodeId, patch));
  writeQueue = run.catch(() => undefined);
  return run;
};

const writeBranchMeta = async (
  conversationId: string,
  nodeId: string,
  patch: Partial<BranchMeta>
): Promise<BranchMetaMap> => {
  const current = await loadBranchMeta(conversationId);
  const merged: BranchMeta = { ...current[nodeId], ...patch };

  (Object.keys(merged) as (keyof BranchMeta)[]).forEach((key) => {
    if (merged[key] === undefined || merged[key] === '') delete merged[key];
  });

  const next = { ...current };
  if (Object.keys(merged).length) next[nodeId] = merged;
  else delete next[nodeId];

  await chrome.storage.local.set({ [storageKey(conversationId)]: next });
  return next;
};
