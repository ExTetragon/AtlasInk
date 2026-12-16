'use strict';

// AtlasInk Jade — 防丢档工程守护器 (ProjectGuard)
// 职责：
// 1. 独立管理自动存档（带显式成功/失败状态回调，绝不静默吞错）；
// 2. 独立管理保护快照库（与自动存档隔离，最多轮转保留 12 份，支持一键恢复、导出、删除）；
// 3. 维护完整命令式 Undo/Redo 栈（覆盖地块涂色/占领、新建/删除势力、改名/改色、清除占领、拖拽国名）。

export const SNAPSHOTS_STORAGE_KEY = 'atlasink_jade_snapshots_v1';
const LEGACY_SNAPSHOTS_KEY = 'atlasjade_ink_snapshots_v1';
export const MAX_SNAPSHOTS = 12;

export function autoSaveKeyForPack(packId) {
  return `hgis_editor_autosave_v3_${packId}`;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTimeStamp(ts) {
  const d = new Date(ts);
  const pad = (x) => String(x).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function safeAutoSaveWorld(packId, world) {
  if (!packId || !world) return { ok: false, error: '当前无活动工程' };
  try {
    const serialized = JSON.stringify(world);
    localStorage.setItem(autoSaveKeyForPack(packId), serialized);
    return { ok: true, bytes: serialized.length, savedAt: Date.now() };
  } catch (err) {
    return {
      ok: false,
      error: err?.name === 'QuotaExceededError'
        ? '浏览器本地存储空间已满，自动保存失败！请立即手动导出工程文件 (.hmap.json)'
        : `自动保存失败：${err?.message || '未知写入异常'}`,
    };
  }
}

export function loadAutoSavedWorld(packId) {
  try {
    const raw = localStorage.getItem(autoSaveKeyForPack(packId));
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || !obj.countries || !obj.owners) return null;
    return obj;
  } catch {
    return null;
  }
}

// ================= 独立保护快照库 =================
export function listProtectionSnapshots() {
  try {
    const raw = localStorage.getItem(SNAPSHOTS_STORAGE_KEY) || localStorage.getItem(LEGACY_SNAPSHOTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function createProtectionSnapshot({ packId, presetId, reason, world }) {
  if (!world) return { ok: false, error: '没有可备份的工程数据' };
  const entry = {
    id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
    packId: packId || world.packId || 'unknown',
    presetId: presetId || '',
    reason: reason || '手动保护快照',
    title: world.title || '未命名工程',
    year: world.year || '',
    countryCount: Object.keys(world.countries || {}).length,
    ownerCount: Object.keys(world.owners || {}).length,
    occCount: Object.keys(world.occupations || {}).length,
    world: JSON.parse(JSON.stringify(world)),
  };

  const list = listProtectionSnapshots();
  list.unshift(entry);

  // 超限轮转；若遇 QuotaExceededError 则自动淘汰最旧快照重试，尽量保住最新快照
  while (list.length > MAX_SNAPSHOTS) list.pop();

  while (list.length > 0) {
    try {
      const payload = JSON.stringify(list);
      localStorage.setItem(SNAPSHOTS_STORAGE_KEY, payload);
      return { ok: true, snapshot: entry, bytes: payload.length };
    } catch (err) {
      if (list.length <= 1) {
        return {
          ok: false,
          error: '保护快照写入失败（浏览器存储空间不足），建议先手动导出 .hmap.json 再继续操作！',
        };
      }
      list.pop();
    }
  }
  return { ok: false, error: '保护快照写入失败' };
}

export function deleteProtectionSnapshot(snapshotId) {
  const list = listProtectionSnapshots().filter((s) => s.id !== snapshotId);
  try {
    localStorage.setItem(SNAPSHOTS_STORAGE_KEY, JSON.stringify(list));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || '删除快照失败' };
  }
}

// ================= 完整命令式 Undo/Redo 执行器 =================
// 支持命令类型：
//   - 'regions'       : 地块归属/占领批量涂改
//   - 'addCountry'    : 新建势力
//   - 'delCountry'    : 删除势力（完整恢复国家信息、归属、占领与国名偏移）
//   - 'editCountry'   : 修改势力名称或配色
//   - 'clearOcc'      : 清空全部占领斜纹
//   - 'moveLabel'     : 拖拽或复位弯曲国名偏移
export function applyUndoCommand(world, cmd, isRedo) {
  if (!world || !cmd) return { rebuildInnerField: true, rebuildBorders: true, rebuildLabels: true };

  switch (cmd.type) {
    case 'regions': {
      for (const ch of cmd.changes) {
        const dict = ch.field === 'occ' ? world.occupations : world.owners;
        const val = isRedo ? ch.next : ch.prev;
        if (val) dict[ch.rid] = val;
        else delete dict[ch.rid];
      }
      return { rebuildInnerField: true, rebuildBorders: true, rebuildLabels: true, activeTag: null };
    }
    case 'addCountry': {
      if (isRedo) {
        world.countries[cmd.tag] = { ...cmd.info };
        return { rebuildInnerField: false, rebuildBorders: false, rebuildLabels: true, activeTag: cmd.tag };
      } else {
        delete world.countries[cmd.tag];
        return { rebuildInnerField: false, rebuildBorders: false, rebuildLabels: true, activeTag: cmd.prevActiveTag };
      }
    }
    case 'delCountry': {
      if (isRedo) {
        delete world.countries[cmd.tag];
        for (const rid of cmd.ownedRids) delete world.owners[rid];
        for (const rid of cmd.occRids) delete world.occupations[rid];
        if (world.labelOverrides) delete world.labelOverrides[cmd.tag];
        return { rebuildInnerField: true, rebuildBorders: true, rebuildLabels: true, activeTag: null };
      } else {
        world.countries[cmd.tag] = { ...cmd.info };
        for (const rid of cmd.ownedRids) world.owners[rid] = cmd.tag;
        for (const rid of cmd.occRids) world.occupations[rid] = cmd.tag;
        if (cmd.labelOverride) {
          world.labelOverrides = world.labelOverrides || {};
          world.labelOverrides[cmd.tag] = { ...cmd.labelOverride };
        }
        return { rebuildInnerField: true, rebuildBorders: true, rebuildLabels: true, activeTag: cmd.tag };
      }
    }
    case 'editCountry': {
      const info = world.countries[cmd.tag];
      if (info) {
        info[cmd.prop] = isRedo ? cmd.next : cmd.prev;
      }
      return {
        rebuildInnerField: false,
        rebuildBorders: false,
        rebuildLabels: cmd.prop === 'name',
        activeTag: cmd.tag,
      };
    }
    case 'clearOcc': {
      world.occupations = isRedo ? {} : { ...cmd.prevOccupations };
      return { rebuildInnerField: false, rebuildBorders: false, rebuildLabels: false, activeTag: null };
    }
    case 'moveLabel': {
      world.labelOverrides = world.labelOverrides || {};
      const val = isRedo ? cmd.next : cmd.prev;
      if (val) world.labelOverrides[cmd.tag] = { ...val };
      else delete world.labelOverrides[cmd.tag];
      return { rebuildInnerField: false, rebuildBorders: false, rebuildLabels: true, activeTag: null };
    }
    default:
      return { rebuildInnerField: true, rebuildBorders: true, rebuildLabels: true };
  }
}

export function describeUndoCommand(cmd) {
  if (!cmd) return '操作';
  switch (cmd.type) {
    case 'regions': return `涂改 ${cmd.changes.length} 个地块`;
    case 'addCountry': return `新建势力「${cmd.info?.name || cmd.tag}」`;
    case 'delCountry': return `删除势力「${cmd.info?.name || cmd.tag}」`;
    case 'editCountry': return cmd.prop === 'color' ? '修改势力配色' : '修改势力名称';
    case 'clearOcc': return '清除全部军事占领';
    case 'moveLabel': return '调整弯曲国名位置';
    default: return '编辑操作';
  }
}
