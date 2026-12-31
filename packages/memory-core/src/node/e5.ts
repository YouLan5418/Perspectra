/** Node port of python/core/vendor/hindsight_api/engine/onnx_slices.py.
 * Hindsight MIT attribution: ../../LICENSE-hindsight.
 * Assets are local, frozen and verified before tokenizer/native session initialization. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Tokenizer } from '@huggingface/tokenizers'
import type * as ort from 'onnxruntime-node'
import { e5Tokens, parseTokenizer, releaseAsset, TOKENIZER_ASSETS } from './e5-tokenizer.ts'
export { E5_MAX_TOKENS } from './e5-tokenizer.ts'

export const E5_REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78'
export const E5_BATCH_SIZE = 8
const ASSETS = {
  'config.json': 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1',
  'sentencepiece.bpe.model': 'cfc8146abe2a0488e9e2a0c56de7952f7c11ab059eca145a0a727afce0db2865',
  'special_tokens_map.json': 'd05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7',
  ...TOKENIZER_ASSETS,
  'onnx/model_quantized.onnx': 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
} as const

/** Return verified bytes, so the session does not reopen an unchecked replacement. No download fallback. */
async function assets(directory: string, pretokenized: boolean) {
  const verified = new Map<string, Buffer>()
  for (const [name, hash] of Object.entries(ASSETS)) {
    const bytes = await readFile(join(directory, name))
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('E5 asset hash mismatch: ' + name)
    if (name === 'onnx/model_quantized.onnx' || (!pretokenized && Object.hasOwn(TOKENIZER_ASSETS, name)))
      verified.set(name, bytes)
    else releaseAsset(bytes)
  }
  return verified
}

/** Python len() counts Unicode code points, not UTF-16 code units. Stable ties preserve input order. */
export function e5Batches(texts: readonly string[], batchSize = E5_BATCH_SIZE): number[][] {
  return batchesForLengths(
    texts.map(t => [...t].length),
    batchSize,
  )
}

function batchesForLengths(lengths: readonly number[], batchSize = E5_BATCH_SIZE): number[][] {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 32) throw new Error('Invalid E5 batch size')
  const order = lengths.map((_, i) => i)
  if (lengths.length > batchSize) order.sort((a, b) => lengths[b]! - lengths[a]!)
  const windows: number[][] = []
  for (let i = 0; i < order.length; i += batchSize) windows.push(order.slice(i, i + batchSize))
  return windows
}

/** Masked mean + L2 normalization. Explicit float32 steps mirror numpy's encoder storage semantics. */
export function meanNormalize(hidden: Float32Array, mask: readonly number[], rows: number, width: number): number[] {
  if (mask.length !== rows || hidden.length !== rows * width || width !== 384)
    throw new Error('Unexpected E5 output shape')
  const out = new Float32Array(width)
  let count = 0
  for (let row = 0; row < rows; row++) {
    if (mask[row] !== 0 && mask[row] !== 1) throw new Error('Invalid E5 attention mask')
    count += mask[row]!
    for (let col = 0; col < width; col++) {
      const value = hidden[row * width + col]!
      if (!Number.isFinite(value)) throw new Error('Non-finite E5 output')
      out[col] = Math.fround(out[col]! + Math.fround(value * mask[row]!))
    }
  }
  for (let col = 0; col < width; col++) out[col] = Math.fround(out[col]! / Math.max(count, 1e-9))
  // Numpy's reduction may use SIMD/pairwise accumulation; parity tool measures the resulting error.
  let squared = 0
  for (const value of out) squared += Math.fround(value * value)
  const norm = Math.fround(Math.sqrt(Math.fround(squared))) || 1
  return Array.from(out, value => Math.fround(value / norm))
}

export class NodeE5 {
  private readonly tokenizer: Tokenizer | undefined
  private readonly session: ort.InferenceSession
  private constructor(tokenizer: Tokenizer | undefined, session: ort.InferenceSession) {
    this.tokenizer = tokenizer
    this.session = session
  }

  static async open(directory: string, pretokenized = false): Promise<NodeE5> {
    const files = await assets(directory, pretokenized)
    const model = files.get('onnx/model_quantized.onnx')!
    // A worker may only count tokens for a remote provider. Keep the native
    // binding out of that path, including in the bundled desktop runtime.
    const { InferenceSession } = await import('onnxruntime-node')
    const session = await InferenceSession.create(model, {
      executionProviders: ['cpu'],
      enableCpuMemArena: false,
    })
    try {
      // ORT parses this frozen ONNX protobuf during create(). Reclaim its private
      // readFile allocation before the vocabulary is built. Never detach a pool.
      releaseAsset(model)
      if (pretokenized) return new NodeE5(undefined, session)
      const tokenizer = parseTokenizer(files.get('tokenizer.json')!, files.get('tokenizer_config.json')!, true)
      return new NodeE5(tokenizer, session)
    } catch (error) {
      await session.release()
      throw error
    }
  }

  tokens(text: string, query = false, truncate = true): number[] {
    if (!this.tokenizer) throw new Error('Expected tokenized E5 input')
    return e5Tokens(this.tokenizer, text, query, truncate)
  }

  async encode(texts: readonly string[], query = false): Promise<number[][]> {
    return this.encodeTokens(
      texts.map(text => [...text].length),
      texts.map(text => this.tokens(text, query)),
    )
  }

  async encodeTokens(lengths: readonly number[], tokens: readonly number[][], batchSize?: number): Promise<number[][]> {
    const { Tensor } = await import('onnxruntime-node')
    const vectors: number[][] = Array.from({ length: lengths.length }, () => [])
    for (const order of batchesForLengths(lengths, batchSize)) {
      const ids = order.map(i => tokens[i]!)
      const length = Math.max(...ids.map(row => row.length))
      const padded = ids.map(row => [...row, ...Array<number>(length - row.length).fill(1)])
      const masks = ids.map(row => [...row.map(() => 1), ...Array<number>(length - row.length).fill(0)])
      const dims = [ids.length, length]
      const feeds: Record<string, ort.Tensor> = {
        input_ids: new Tensor('int64', BigInt64Array.from(padded.flat(), BigInt), dims),
        attention_mask: new Tensor('int64', BigInt64Array.from(masks.flat(), BigInt), dims),
      }
      if (this.session.inputNames.includes('token_type_ids'))
        feeds.token_type_ids = new Tensor('int64', new BigInt64Array(ids.length * length), dims)
      let result: ort.InferenceSession.ReturnType = {}
      try {
        result = await this.session.run(feeds)
        const tensor = result[this.session.outputNames[0]!]!
        if (
          tensor.type !== 'float32' ||
          tensor.dims.length !== 3 ||
          tensor.dims[0] !== ids.length ||
          tensor.dims[1] !== length ||
          tensor.dims[2] !== 384
        )
          throw new Error('Frozen E5 model output differs')
        const hidden = tensor.data as Float32Array
        for (let i = 0; i < order.length; i++)
          vectors[order[i]!] = meanNormalize(
            hidden.subarray(i * length * 384, (i + 1) * length * 384),
            masks[i]!,
            length,
            384,
          )
      } finally {
        for (const tensor of Object.values(result)) tensor.dispose()
        for (const tensor of Object.values(feeds)) tensor.dispose()
      }
    }
    return vectors
  }
  async close() {
    await this.session.release()
  }
}
