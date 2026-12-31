import { expect, it, vi } from 'vitest'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { Tokenizer } from '@huggingface/tokenizers'
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { markAsUntransferable } from 'node:worker_threads'
import { e5Batches, meanNormalize, NodeE5, E5_REVISION } from './e5.ts'
import { createE5Worker } from './e5-client.ts'
import { projectionTokenizer, releaseAsset } from './e5-tokenizer.ts'
import { coreAssetDirectory, hasCoreAssets } from '../node-paths.ts'

it('keeps the frozen E5 identity and Python code-point batching, including stable ties', async () => {
  const manifest = JSON.parse(await readFile('packages/memory-core/e5-assets.json', 'utf8'))
  expect(E5_REVISION).toBe(manifest.revision)
  expect(e5Batches(['a', 'bbb'])).toEqual([[0, 1]])
  expect(e5Batches(['a', 'bbb', 'cc'], 2)).toEqual([[1, 2], [0]])
  expect(() => e5Batches(['a'], 0)).toThrow('batch size')
  expect(e5Batches(['😀', '中', 'abc', 'def', '', 'x', 'y', 'z', '12345'])).toEqual([[8, 2, 3, 0, 1, 5, 6, 7], [4]])
})
it('masks padding before normalization and refuses malformed native results', () => {
  const hidden = new Float32Array(384 * 2)
  hidden[0] = 3
  hidden[1] = 4
  hidden.fill(100, 384)
  expect(meanNormalize(hidden, [1, 0], 2, 384).slice(0, 2)).toEqual([Math.fround(0.6), Math.fround(0.8)])
  expect(() => meanNormalize(hidden, [2, 0], 2, 384)).toThrow('mask')
  hidden[0] = NaN
  expect(() => meanNormalize(hidden, [1, 0], 2, 384)).toThrow('Non-finite')
})
it('fails closed on changed local assets before any inference or remote fallback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e5-invalid-'))
  try {
    await writeFile(join(dir, 'config.json'), '{}')
    await expect(NodeE5.open(dir)).rejects.toThrow('hash mismatch')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it.runIf(hasCoreAssets())('releases the native session if the verified tokenizer fails its framing check', async () => {
  const release = vi.fn(async () => {})
  const open = vi.spyOn(InferenceSession, 'create').mockResolvedValue({ release } as unknown as InferenceSession)
  const special = vi.spyOn(Tokenizer.prototype, 'token_to_id').mockReturnValue(-1)
  try {
    await expect(NodeE5.open(coreAssetDirectory())).rejects.toThrow('special tokens differ')
    expect(release).toHaveBeenCalledTimes(1)
  } finally {
    special.mockRestore()
    open.mockRestore()
  }
})
it('leaves sliced, shared and explicitly protected buffers intact when releasing E5 assets', () => {
  const owned = Buffer.alloc(8192, 42)
  releaseAsset(owned.subarray(1))
  expect(owned.at(-1)).toBe(42)
  markAsUntransferable(owned.buffer)
  releaseAsset(owned)
  expect(owned[0]).toBe(42)
  const shared = Buffer.from(new SharedArrayBuffer(8192))
  releaseAsset(shared)
  expect(shared.byteLength).toBe(8192)
})
it.runIf(hasCoreAssets())('reclaims the private ONNX file buffer only after the native load completes', async () => {
  const release = vi.fn(async () => {})
  let bytes: Uint8Array | undefined
  const open = vi.spyOn(InferenceSession, 'create').mockImplementation(async input => {
    if (!(input instanceof Uint8Array)) throw new Error('Expected verified bytes')
    bytes = input
    await Promise.resolve()
    expect(bytes.byteLength).toBeGreaterThan(0)
    return { release } as unknown as InferenceSession
  })
  try {
    const encoder = await NodeE5.open(coreAssetDirectory(), true)
    await encoder.close()
    expect(release).toHaveBeenCalledTimes(1)
    expect(bytes?.byteLength).toBe(0)
  } finally {
    open.mockRestore()
  }
})
it.runIf(hasCoreAssets())('shares the budget tokenizer without changing E5 query or passage vectors', async () => {
  const directory = coreAssetDirectory()
  const texts = ['我喜欢热茶。', '🌙 Meet at 8?', '周末去博物馆。'.repeat(70)]
  const signal = new AbortController().signal
  async function encode(tokenize?: (text: string, query: boolean) => number[]) {
    const client = createE5Worker(directory, undefined, tokenize)
    try {
      return [await client.encode(texts, false, signal, 2), await client.encode(texts, true, signal, 2)]
    } finally {
      await client.close()
    }
  }
  const standalone = await encode()
  const shared = projectionTokenizer(directory)
  expect(shared.count(texts[2]!, 'passage')).toBeGreaterThan(256)
  expect(shared.tokens(texts[2]!, false)).toHaveLength(256)
  expect(await encode(shared.tokens)).toEqual(standalone)
})
it('runs in a Node worker and rejects missing assets without exposing paths; closes idempotently', async () => {
  const client = createE5Worker('/nonexistent/private-asset-location')
  try {
    await expect(client.encode(['私密文字'], false, new AbortController().signal)).rejects.toThrow(
      'Local E5 request failed',
    )
  } finally {
    await client.close()
    await client.close()
  }
  await expect(client.encode([], false, new AbortController().signal)).rejects.toThrow('cancelled')
})
it('does not start an already cancelled CPU request', async () => {
  const client = createE5Worker('/unavailable')
  const abort = new AbortController()
  abort.abort()
  await expect(client.encode(['abc'], false, abort.signal)).rejects.toThrow('cancelled')
  await client.close()
})

it('rejects concurrent work and terminates running CPU work on abort', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e5-cancel-'))
  // Protocol/lifecycle fixture, deliberately not an E5 inference or parity substitute.
  const entry = join(dir, 'busy.mjs')
  await writeFile(entry, "import {parentPort} from 'node:worker_threads';parentPort.on('message',()=>{while(true){}})")
  const { pathToFileURL } = await import('node:url')
  const client = createE5Worker('/unused', pathToFileURL(entry))
  try {
    const abort = new AbortController()
    const pending = client.encode(['abc'], false, abort.signal)
    const rejected = expect(pending).rejects.toThrow('closed')
    await expect(client.encode(['def'], false, new AbortController().signal)).rejects.toThrow('busy')
    await new Promise(done => setTimeout(done, 100))
    abort.abort()
    await rejected
    await client.close()
  } finally {
    await client.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 5000)

it('disposes native input tensors when inference rejects', async () => {
  const dispose = vi.spyOn(Tensor.prototype, 'dispose')
  const encoder = Reflect.construct(NodeE5, [
    { encode: () => ({ ids: [0, 42, 2] }) },
    {
      inputNames: ['input_ids', 'attention_mask'],
      run: async () => {
        throw new Error('native inference rejected')
      },
    },
  ]) as NodeE5
  try {
    await expect(encoder.encode(['test'])).rejects.toThrow('native inference rejected')
    expect(dispose).toHaveBeenCalledTimes(2)
  } finally {
    dispose.mockRestore()
  }
})
