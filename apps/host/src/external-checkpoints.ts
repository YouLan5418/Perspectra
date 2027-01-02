import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hasExactKeys, hashWorldJson, isJsonObject } from '@perspectra/sdk/contracts'

export const EXTERNAL_CHECKPOINTS_FILE = 'external-checkpoints.json'
export const RESTORE_CHECKPOINTS_FILE = 'restore-checkpoints.json'

export interface ExternalCheckpointRecord {
  readonly capability: string
  readonly version: string
  readonly checkpointId: string
  readonly token: string
  readonly digest: string
  readonly capturedAt: string
}
export interface ExternalCheckpointManifest {
  readonly schemaVersion: 1
  readonly checkpointId: string
  readonly capturedAt: string
  readonly records: readonly ExternalCheckpointRecord[]
}

export function externalCheckpointDigest(
  record: Pick<ExternalCheckpointRecord, 'capability' | 'version' | 'checkpointId' | 'token'>,
): string {
  return hashWorldJson('external-checkpoint/v1', {
    capability: record.capability,
    version: record.version,
    checkpointId: record.checkpointId,
    token: record.token,
  })
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

export function validateExternalCheckpoints(value: unknown): ExternalCheckpointManifest {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ['schemaVersion', 'checkpointId', 'capturedAt', 'records']) ||
    value.schemaVersion !== 1 ||
    !nonempty(value.checkpointId) ||
    !nonempty(value.capturedAt) ||
    !Array.isArray(value.records) ||
    value.records.length < 1 ||
    value.records.length > 16
  )
    throw new TypeError('外部检查点清单损坏。')

  const { checkpointId, capturedAt } = value
  const records: ExternalCheckpointRecord[] = []
  const seen = new Set<string>()
  for (const item of value.records) {
    if (
      !isJsonObject(item) ||
      !hasExactKeys(item, ['capability', 'version', 'checkpointId', 'token', 'digest', 'capturedAt'])
    )
      throw new TypeError('外部检查点记录字段不完整或含未知字段。')
    const { capability, version, token, digest, capturedAt: time } = item
    if (
      !nonempty(capability) ||
      seen.has(capability) ||
      !nonempty(version) ||
      item.checkpointId !== checkpointId ||
      !nonempty(time) ||
      !nonempty(token) ||
      Buffer.byteLength(token) > 4096 ||
      digest !== externalCheckpointDigest({ capability, version, checkpointId, token })
    )
      throw new TypeError('外部检查点记录无效或摘要不匹配。')
    seen.add(capability)
    records.push({ capability, version, checkpointId, token, digest, capturedAt: time })
  }
  return { schemaVersion: 1, checkpointId, capturedAt, records }
}

export function writeExternalCheckpoints(
  directory: string,
  records: readonly ExternalCheckpointRecord[],
  fileName = EXTERNAL_CHECKPOINTS_FILE,
): ExternalCheckpointManifest {
  const manifest = validateExternalCheckpoints({
    schemaVersion: 1,
    checkpointId: records[0]?.checkpointId,
    capturedAt: records[0]?.capturedAt,
    records,
  })
  const path = join(directory, fileName)
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary, JSON.stringify(manifest), { flag: 'wx', flush: true })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
  return manifest
}

export function readExternalCheckpoints(
  directory: string,
  fileName = EXTERNAL_CHECKPOINTS_FILE,
): ExternalCheckpointManifest | undefined {
  let text: string
  try {
    text = readFileSync(join(directory, fileName), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  // 解析错误可能带出原文片段，避免将设备令牌写进诊断信息。
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new TypeError('外部检查点文件损坏。')
  }
  return validateExternalCheckpoints(value)
}

export function clearPendingRestoreCheckpoints(directory: string): void {
  rmSync(join(directory, RESTORE_CHECKPOINTS_FILE), { force: true })
}
