import type {
  CommitRoundRequest,
  TransactionId,
  WorldAddress,
  WorldEventDraft,
  WorldHash,
  WorldJsonObject,
  WorldJsonValue,
} from '@perspectra/sdk/contracts'

/** 冷升级分类结果：无变更、纯展示更新、增量新增兼容升级或破坏性变更。 */
export type ManifestUpgradeKind = 'unchanged' | 'cosmetic' | 'additive' | 'breaking'

/** 启动前多包组合中单个扩展层的不可变身份指纹。 */
export interface PackLayerIdentity extends WorldJsonObject {
  readonly packId: string
  readonly packVersion: string
  readonly packHash: WorldHash
}

/** 阻断或提示修订升级的具体差异项。 */
export interface ManifestUpgradeIssue extends WorldJsonObject {
  readonly code: string
  readonly path: string
  readonly message: string
}

/** Core 与 Host 共享的权威修订冷升级分析计划。 */
export interface ManifestUpgradePlan {
  readonly kind: ManifestUpgradeKind
  readonly compatible: boolean
  readonly fromManifestHash: WorldHash
  readonly toManifestHash: WorldHash
  readonly fromPackHash: WorldHash
  readonly toPackHash: WorldHash
  readonly revisionId: string
  readonly addedLocationIds: readonly string[]
  readonly addedEntityIds: readonly string[]
  readonly addedTemplateIds: readonly string[]
  readonly addedCharacterIds: readonly string[]
  readonly initialEvents: readonly WorldEventDraft[]
  readonly issues: readonly ManifestUpgradeIssue[]
}

/** Core 专用短事务冷升级请求。普通 commitRound 禁止提交 pack.upgraded 事件。 */
export interface UpgradeBranchManifestRequest {
  readonly address: WorldAddress
  readonly expectedHeadSeq: number
  readonly expectedTick: number
  readonly fromManifestHash: WorldHash
  readonly toManifest: WorldJsonValue
  readonly toManifestHash: WorldHash
  readonly transactionId: TransactionId
  readonly roundId: CommitRoundRequest['roundId']
  readonly correlationId: string
  readonly writerFencingToken?: number
  readonly layers?: readonly PackLayerIdentity[]
  readonly additionalInitialEvents?: readonly WorldEventDraft[]
}

/** Core 专用短事务冷升级返回结果。 */
export interface UpgradeBranchManifestResult {
  readonly status: 'upgraded' | 'already_upgraded'
  readonly headSeq: number
  readonly tick: number
  readonly bundleHash: WorldHash
  readonly manifestHash: WorldHash
  readonly revisionId: string
  readonly upgradeKind: 'cosmetic' | 'additive'
}

/** 分支事件前缀中生效过的单条清单修订记录。 */
export interface BranchManifestRevision {
  readonly seq: number
  readonly tick: number
  readonly manifestHash: WorldHash
  readonly packHash: WorldHash
  readonly revisionId: string
  readonly upgradeKind: 'genesis' | 'cosmetic' | 'additive'
  readonly layers?: readonly PackLayerIdentity[]
}

/** 只读读取单分支存档的永久地址与当前生效修订摘要。 */
export interface StoredBranchIdentity {
  readonly address: WorldAddress
  readonly headSeq: number
  readonly tick: number
  readonly genesisManifestHash: WorldHash
  readonly activeManifestHash: WorldHash
  readonly activePackHash: WorldHash
  readonly packId: string
  readonly revisionCount: number
}
