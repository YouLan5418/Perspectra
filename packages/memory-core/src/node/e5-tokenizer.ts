import { Tokenizer } from '@huggingface/tokenizers'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { isMarkedAsUntransferable } from 'node:worker_threads'

export const E5_MAX_TOKENS = 256
export const TOKENIZER_ASSETS = {
  'tokenizer.json': '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
  'tokenizer_config.json': 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
} as const

/** Only for private readFile allocations after their last use. Never detach a shared pool or slice. */
export function releaseAsset(bytes: Buffer) {
  const buffer = bytes.buffer
  if (buffer instanceof ArrayBuffer && bytes.byteLength === buffer.byteLength && !isMarkedAsUntransferable(buffer))
    buffer.transfer(0)
}

export function parseTokenizer(vocabulary: Buffer, config: Buffer, frozen: boolean) {
  const data = JSON.parse(vocabulary.toString())
  releaseAsset(vocabulary)
  const tokenizer = new Tokenizer(data, JSON.parse(config.toString()))
  if (
    frozen &&
    (tokenizer.token_to_id('<s>') !== 0 || tokenizer.token_to_id('</s>') !== 2 || tokenizer.token_to_id('<pad>') !== 1)
  )
    throw new Error('Frozen E5 special tokens differ')
  return tokenizer
}

export function e5Tokens(tokenizer: Tokenizer, text: string, query: boolean, truncate = true): number[] {
  const encoded = tokenizer.encode((query ? 'query: ' : 'passage: ') + text).ids
  // Frozen XLM-R uses one leading <s> and one trailing </s>. Truncate content before the final token.
  if (encoded[0] !== 0 || encoded.at(-1) !== 2) throw new Error('Frozen E5 sequence framing differs')
  return truncate && encoded.length > E5_MAX_TOKENS ? [...encoded.slice(0, E5_MAX_TOKENS - 1), 2] : encoded
}

/** The Core worker already tokenizes for passage and query budgets. Only the
 * frozen vocabulary may supply ids to the native encoder. */
export function projectionTokenizer(directory: string) {
  const vocabulary = readFileSync(join(directory, 'tokenizer.json'))
  const config = readFileSync(join(directory, 'tokenizer_config.json'))
  const frozen =
    createHash('sha256').update(vocabulary).digest('hex') === TOKENIZER_ASSETS['tokenizer.json'] &&
    createHash('sha256').update(config).digest('hex') === TOKENIZER_ASSETS['tokenizer_config.json']
  const tokenizer = parseTokenizer(vocabulary, config, frozen)
  return {
    count: (value: string, prefix: 'query' | 'passage') => tokenizer.encode(prefix + ': ' + value).ids.length,
    tokens(value: string, query: boolean) {
      if (!frozen) throw new Error('E5 asset hash mismatch: tokenizer')
      return e5Tokens(tokenizer, value, query)
    },
  }
}
