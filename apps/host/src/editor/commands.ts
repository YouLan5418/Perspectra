import { actorTreeBook, saveActorTrees } from './actor-tree.ts'
import { withEditorStateDefinitions } from './rule-source.ts'
import { componentReferences, stateReferences } from './state-references.ts'
import { operationGrantBook, saveOperationGrants } from './operation-grants.ts'
import { operationToolGuidanceReport } from './operation-tool-guidance.ts'
import { queryCapabilities } from './capabilities.ts'
import { pluginConfigBook, savePluginConfig } from './plugin-config.ts'
import { authorScriptSource } from './rule-source.ts'
import { readAuthorScript, saveAuthorScript } from './author-scripts.ts'
import { scanEffectivePackFlow } from './pack-flow.ts'
import { readHandActivity, readRulingScript, saveRulingScript, assistRulingScript } from './adjudication-files.ts'
import { activityReferences } from './activity-references.ts'
import { itemUses } from './item-uses.ts'
import { previewPlacement } from './item-placement-preview.ts'
import { previewExits } from './location-exits.ts'
import { saveItemTemplate } from './item-template.ts'
import {
  interactionScript,
  interactionsDraft,
  saveInteractionsDraft,
  ejectInteractions,
  saveInteractionScript,
  assistInteractionScript,
  draftInteraction,
} from './interaction-script.ts'
import { knowledgeFields, buildKnowledgeCondition, saveKnowledgeRequest } from './knowledge-fields.ts'
import type { KnowledgeCondition } from '@perspectra/world-pack/editor-knowledge'
import { eventOptions, eventReferences, checkRuleDependencies } from './event-options.ts'
import { stageBook, stageCandidates, saveStage } from './stage.ts'
import { stageStyle, saveStageStyle } from './stage-style.ts'
import { assetTarget, importStageArt, stageArtFiles, stageArtPreview } from './stage-art.ts'
import { communicationBook, saveCommunication } from './communication.ts'
import { cardsBook, saveCards } from './cards.ts'
import { pluginRequirements, savePluginRequirements } from './plugin-requirements.ts'
import { pacingBook, savePacing, pacingReferences } from './pacing-settings.ts'
import { modeReferences } from './mode-source.ts'
import { reflectionBook, reflectionReferences, saveReflection } from './reflection.ts'
import { autonomyBook, autonomyCandidates, saveAutonomy } from './autonomy.ts'
import { trpgBook, saveTrpg, modeCandidates } from './trpg.ts'
import { worldSetup, saveSetup, setupCandidates } from './world-setup.ts'
import { saveItemActions } from './item-actions.ts'
import { playExit } from './rpg-exit-play.ts'
import { playRpgJourney } from './rpg-journey-play.ts'
import { playRpgItem } from './rpg-item-play.ts'
import { playRpgCue } from './rpg-cue-play.ts'
import { rpgBook, saveRpg, rpgCueCandidates } from './rpg.ts'
import { playRpg } from './rpg-play.ts'
import { rulingTargets } from '@perspectra/world-pack/editor-fields'
import { activityPageCandidates } from './activity-page-candidates.ts'
import { activityPages, saveActivityPage, importActivityPageFile } from './activity-pages.ts'
import {
  presetBook,
  presetCandidates,
  presetReferences,
  presetSample,
  validatePresets,
  savePreset,
  assistPreset,
} from './presets.ts'
import { playPresets } from './preset-play.ts'
import { knowledgeBook, knowledgeCandidates, knowledgeReferences, saveKnowledge, assistKnowledge } from './knowledge.ts'
import { playKnowledge } from './knowledge-play.ts'
import { ruleCandidates, ruleReferences, saveRule, assistRule } from './rules.ts'
import { graphPorts, parseGraph } from './activity-graph.ts'
import { exportProject, playActivity, playRules } from './export.ts'
import { manifest, readProject, saveGraph } from './project.ts'
import { assistActivity, applyAssistantChanges } from './assistant.ts'
import {
  worldRecords,
  queryRecords,
  saveEditorRecord,
  saveLocationOpening,
  placeCharacter,
  setLocationOpeningActive,
} from './world-records.ts'
import { assistRecord, previewOpening } from './workspace.ts'
import { fields } from '@perspectra/world-pack/editor-fields'
import { encounterTables, saveTables, previewTable, tableReferences } from './encounter-tables.ts'
import { testsBook, saveTest, deleteTest, runTests, exportTests } from './tests.ts'

/** The browser and agent CLI both call these operations. */
export async function editorCommand(...args: Parameters<typeof dispatchEditorCommand>) {
  return withEditorStateDefinitions(() => dispatchEditorCommand(...args))
}
async function dispatchEditorCommand(
  root: string,
  body: Record<string, unknown>,
  destination?: string,
  signal?: AbortSignal,
  assertWritable?: () => void,
) {
  const checkWorkspace = () => {
    signal?.throwIfAborted()
    assertWritable?.()
  }
  switch (body.operation) {
    case 'operation-grants':
      return operationGrantBook(root)
    case 'operation-tool-guidance':
      return operationToolGuidanceReport((await operationGrantBook(root)).operations)
    case 'operation-grants-save':
      return saveOperationGrants(root, body, signal)
    case 'capabilities':
      return queryCapabilities(root, body.id, {
        includeGameplayDeclarations: body.includeGameplayDeclarations === true,
      })
    case 'tests-book':
      return testsBook(root)
    case 'tests-save':
      return saveTest(root, body)
    case 'tests-delete':
      return deleteTest(root, body)
    case 'tests-run':
      // Private workbench response only. The CLI passes just the selected ids.
      return runTests(root, body.ids, signal, body.includeRevisions === true)
    case 'tests-export':
      return exportTests(root, destination)
    case 'tables':
      return encounterTables(root)
    case 'tables-save':
      return saveTables(root, body)
    case 'tables-preview':
      return previewTable(root, body)
    case 'interactions-draft':
      return interactionsDraft(root)
    case 'interactions-draft-save':
      return saveInteractionsDraft(root, body, signal)
    case 'interactions-eject':
      return ejectInteractions(root, body, signal)
    case 'interaction-script':
      return interactionScript(root)
    case 'interaction-script-save':
      return saveInteractionScript(root, body, signal)
    case 'interaction-script-draft':
      return draftInteraction(root, body)
    case 'interaction-script-assist':
      return assistInteractionScript(root, body, signal)
    case 'stage':
      return stageBook(root, body)
    case 'stage-style':
      return stageStyle(root)
    case 'stage-style-save':
      return saveStageStyle(root, body)
    case 'stage-save':
      return saveStage(root, body)
    case 'stage-candidates':
      return stageCandidates(root, body)
    case 'stage-art-import':
      return importStageArt(root, body)
    case 'stage-art-preview':
      return stageArtPreview(root, body.path)
    case 'reflection':
      return reflectionBook(root)
    case 'reflection-save':
      return saveReflection(root, body)
    case 'reflection-references':
      return reflectionReferences(root, body.kind, body.id)
    case 'actor-tree':
      return actorTreeBook(root)
    case 'actor-tree-enable':
    case 'actor-tree-save':
      return saveActorTrees(root, body)
    case 'autonomy':
      return autonomyBook(root)
    case 'autonomy-enable':
    case 'autonomy-save':
      return saveAutonomy(root, body)
    case 'communication':
      return communicationBook(root)
    case 'communication-enable':
    case 'communication-save':
      return saveCommunication(root, body)
    case 'plugin-requirements':
      return pluginRequirements(root)
    case 'plugin-requirements-save':
      return savePluginRequirements(root, body)
    case 'cards':
      return cardsBook(root)
    case 'cards-enable':
    case 'cards-save':
      return saveCards(root, body, checkWorkspace)
    case 'mode-references':
      return modeReferences(root, body.kind, body.id)
    case 'world-setup':
      return worldSetup(root, body)
    case 'world-setup-save':
      return saveSetup(root, body)
    case 'world-setup-candidates':
      return setupCandidates(root, body)
    case 'trpg':
      return trpgBook(root)
    case 'trpg-enable':
    case 'trpg-save':
      return saveTrpg(root, body)
    case 'mode-candidates':
      return body.mode === 'autonomy' ? autonomyCandidates(root, body) : modeCandidates(root, body)
    case 'item-uses':
      return itemUses(root, body.id)
    case 'item-actions-save':
      return saveItemActions(root, body)
    case 'rpg-exit-play':
      return playExit(root, body, signal)
    case 'rpg-cue-candidates':
      return rpgCueCandidates(root, body)
    case 'rpg-cue-play':
      return playRpgCue(root, body, signal)
    case 'rpg-journey-play':
      return playRpgJourney(root, body, signal)
    case 'rpg-item-play':
      return playRpgItem(root, body, signal)
    case 'plugin-configs':
      return pluginConfigBook(root)
    case 'plugin-config-save':
      return savePluginConfig(root, body, checkWorkspace)
    case 'gameplay':
      return rpgBook(root)
    case 'rpg-enable':
    case 'rpg-save':
      return saveRpg(root, body)
    case 'rpg-play':
      return playRpg(root, body, signal)
    case 'scripts': {
      const project = readProject(root)
      return {
        adjudications: project.adjudications,
        activities: project.scripts,
        status: !!authorScriptSource(root, 'status'),
        pacing: !!authorScriptSource(root, 'pacing'),
      }
    }
    case 'script-read':
      if (body.kind === 'status' || body.kind === 'pacing') return readAuthorScript(root, body.kind, body.key)
      return body.kind === 'activity' ? readHandActivity(root, body.key) : readRulingScript(root, body.key)
    case 'script-save':
      if (body.kind === 'status' || body.kind === 'pacing') return saveAuthorScript(root, body.kind, body, signal)
      return saveRulingScript(root, body, signal)
    case 'script-assist':
      if (body.kind === 'status') throw new TypeError('请手动编辑状态脚本')
      if (body.kind === 'pacing') throw new TypeError('请手动编辑节奏脚本')
      return assistRulingScript(root, body, signal)
    case 'ruling-candidates': {
      const project = readProject(root),
        graph = project.graphs.find(g => g.key === body.key)
      if (!graph) throw new TypeError('请选择活动')
      return {
        targets: rulingTargets(project.rules.variables, graph.variables ?? [], graph.key),
        scripts: project.adjudications,
      }
    }
    case 'activity-page-candidates':
      return activityPageCandidates(root, body, signal)
    case 'activity-pages':
      return activityPages(root)
    case 'activity-page-save':
      return saveActivityPage(root, body)
    case 'activity-page-import':
      return importActivityPageFile(root, body)
    case 'presets':
      return presetBook(root)
    case 'preset-candidates':
      return presetCandidates(root)
    case 'preset-references':
      return presetReferences(root, body.id)
    case 'preset-sample':
      return presetSample(body, signal)
    case 'preset-validate':
      return validatePresets(root)
    case 'preset-save':
      return savePreset(root, body)
    case 'preset-assist':
      return assistPreset(root, body, signal)
    case 'preset-play':
      return playPresets(root, body, signal)
    case 'knowledge-references':
      return knowledgeReferences(root, body.kind, body.id, body.activity)
    case 'knowledge':
      return knowledgeBook(root, body.includeDocuments === true)
    case 'knowledge-fields':
      return knowledgeFields(root)
    case 'knowledge-condition':
      return buildKnowledgeCondition(root, body.condition as KnowledgeCondition)
    case 'knowledge-candidates':
      return knowledgeCandidates(root)
    case 'knowledge-save':
      return saveKnowledgeRequest(root, body)
    case 'knowledge-budget':
      return saveKnowledge(root, body)
    case 'knowledge-play':
      return playKnowledge(root, body, signal)
    case 'knowledge-assist':
      return assistKnowledge(root, body, signal)
    case 'rule-candidates':
      return ruleCandidates(readProject(root), body.field, body.activity)
    case 'event-candidates':
      return eventOptions(root)
    case 'event-references':
      return eventReferences(root, body.kind, body.id)
    case 'state-references':
      if (body.kind === 'entity' || body.kind === 'location') return componentReferences(root, body)
      return stateReferences(root, body)
    case 'rule-references':
      if (body.kind === 'world')
        return (await stateReferences(root, body)).references
          .filter(row => row.section !== 'knowledge' && row.section !== 'module')
          .map(({ section, id, field, label, choice }) => ({
            section,
            id,
            field,
            label,
            ...(choice ? { choice } : {}),
          }))
      return [
        ...ruleReferences(readProject(root), body.kind, body.id, body.activity),
        ...tableReferences(root, body.kind, body.id),
        ...(body.kind === 'local' ? knowledgeReferences(root, body.kind, body.id, body.activity) : []),
      ]
    case 'pacing':
      return pacingBook(root)
    case 'pacing-save':
      return savePacing(root, body)
    case 'pacing-references':
      return pacingReferences(root, body.kind, body.id)
    case 'rule-play':
      return playRules(root, body.rounds ?? 1)
    case 'rule-save':
      await checkRuleDependencies(root, body)
      checkWorkspace()
      return saveRule(root, body)
    case 'rule-assist':
      return assistRule(root, body, signal)
    case 'pack-flow':
      return scanEffectivePackFlow(root)
    case 'records':
      return { ...worldRecords(root), fields }
    case 'item-placement':
      return previewPlacement(worldRecords(root), body)
    case 'location-exits':
      return previewExits(worldRecords(root).records, body)
    case 'item-template-save':
      return saveItemTemplate(root, body)
    case 'candidates':
    case 'references':
      return queryRecords(root, body)
    case 'record-save':
      return saveEditorRecord(root, body)
    case 'place-character':
      return placeCharacter(root, body)
    case 'location-opening-active':
      return setLocationOpeningActive(root, body)
    case 'location-opening-save':
      return saveLocationOpening(root, body)
    case 'record-assist':
      return assistRecord(root, body, signal)
    case 'opening':
      return previewOpening(root, body, signal)
    case 'overview': {
      const project = readProject(root)
      const m = manifest(root)
      return {
        version: m.packVersion,
        activities: project.graphs.map(g => ({ key: g.key, title: g.title, count: graphPorts(g).length })),
        scripts: project.scripts,
        cover: assetTarget('cover', '', stageArtFiles(root)).path,
      }
    }
    case 'activity-references':
      return activityReferences(readProject(root)).filter(
        r =>
          (body.activity === undefined || r.activity === body.activity) &&
          (body.choice === undefined || r.choice === body.choice) &&
          (body.kind === undefined || r.kind === body.kind) &&
          (body.id === undefined || r.id === body.id) &&
          (body.scope === undefined || r.scope === body.scope),
      )
    case 'open':
      return readProject(root)
    case 'save':
      if (body.withUndo === true) return applyAssistantChanges(root, parseGraph(body.base), parseGraph(body.graph))
      return saveGraph(root, body.base, body.graph)
    case 'export':
      return exportProject(root, destination)
    case 'assist':
      return assistActivity(root, body, undefined, signal)
    case 'play': {
      if (typeof body.key !== 'string' || (body.choice !== undefined && typeof body.choice !== 'string'))
        throw new TypeError('需要活动或选项标识')
      const scenes = body.scenes ?? {}
      if (
        !scenes ||
        typeof scenes !== 'object' ||
        Array.isArray(scenes) ||
        Object.values(scenes).some(v => typeof v !== 'string')
      )
        throw new TypeError('试玩地点格式无效')
      return playActivity(
        root,
        body.key,
        scenes as Record<string, string>,
        body.choice,
        body.expected === undefined ? undefined : parseGraph(body.expected),
        { take: body.take, world: body.world, operations: body.operations },
      )
    }
    default:
      throw new TypeError('未知编辑操作')
  }
}
