import { expect, test } from '@jest/globals'
import type { StorageBucketOptions } from '../src/parts/Cache/Cache.ts'
import * as Cache from '../src/parts/Cache/Cache.ts'

const withGlobals = async (values: Readonly<Record<string, unknown>>, fn: () => Promise<void>): Promise<void> => {
  const descriptors = new Map<string, PropertyDescriptor | undefined>()
  for (const [key, value] of Object.entries(values)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  try {
    await fn()
  } finally {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        delete (globalThis as Record<string, unknown>)[key]
      }
    }
  }
}

test('cache items preserve binary bodies and headers in the selected storage bucket', async (): Promise<void> => {
  type CacheStub = {
    match: (request: string) => Promise<Readonly<Response> | undefined>
    // eslint-disable-next-line @typescript-eslint/prefer-readonly-parameter-types -- Cache.put receives a native Response value.
    put: (request: string, response: Readonly<Response>) => Promise<void>
  }
  const records = new Map<string, Map<string, Readonly<Response>>>()
  const opened: Array<{ bucketName: string; options: Readonly<StorageBucketOptions> }> = []
  const navigator = {
    storageBuckets: {
      async open(
        bucketName: string,
        options: Readonly<StorageBucketOptions>,
      ): Promise<{ caches: { open: (cacheName: string) => Promise<CacheStub> } }> {
        opened.push({ bucketName, options })
        return {
          caches: {
            async open(cacheName: string): Promise<CacheStub> {
              const key = `${bucketName}:${cacheName}`
              if (!records.has(key)) {
                records.set(key, new Map())
              }
              const entries = records.get(key) ?? new Map<string, Readonly<Response>>()
              records.set(key, entries)
              return {
                async match(request: string): Promise<Readonly<Response> | undefined> {
                  return entries.get(request)
                },
                async put(
                  request: string,
                  // eslint-disable-next-line @typescript-eslint/prefer-readonly-parameter-types -- Cache.put receives a native Response value.
                  response: Readonly<Response>,
                ): Promise<void> {
                  entries.set(request, response)
                },
              }
            },
          },
        }
      },
    },
  }
  await withGlobals({ navigator }, async () => {
    const options = { expires: 1234, quota: 1024 }
    const bytes = Uint8Array.of(0, 255, 128, 65)
    expect(
      await Cache.setCacheStorageItem('/readme', bytes, 'extensions', { 'Content-Type': 'application/octet-stream' }, 'extension-cache', options),
    ).toStrictEqual({ success: true })
    expect(await Cache.getCacheStorageItem('/readme', 'extensions', 'extension-cache', options)).toStrictEqual({
      body: bytes.buffer,
      headers: { 'content-type': 'application/octet-stream' },
      status: 200,
      statusText: '',
    })
    expect(await Cache.getCacheStorageItem('/readme', 'extensions', 'other-bucket', options)).toBeNull()
    expect(await Cache.getCacheStorageItem('/readme', 'other-cache', 'extension-cache', options)).toBeNull()
    expect(opened[0]).toStrictEqual({ bucketName: 'extension-cache', options })
  })
})

test('cache write failures are returned as error values', async (): Promise<void> => {
  await withGlobals(
    {
      caches: {
        async open(): Promise<{ put: () => Promise<void> }> {
          return {
            async put(): Promise<void> {
              throw new Error('quota exceeded')
            },
          }
        },
      },
    },
    async () => {
      expect(await Cache.setCacheStorageItem('/readme', 'text')).toStrictEqual({
        errorCode: 'CACHE_STORAGE_WRITE_FAILED',
        errorMessage: 'quota exceeded',
        success: false,
      })
    },
  )
  await withGlobals(
    {
      navigator: {
        storageBuckets: {
          async open(): Promise<never> {
            throw new Error('bucket unavailable')
          },
        },
      },
    },
    async () => {
      expect(await Cache.setCacheStorageItem('/readme', 'text', 'extensions', {}, 'extension-cache')).toStrictEqual({
        errorCode: 'CACHE_STORAGE_WRITE_FAILED',
        errorMessage: 'bucket unavailable',
        success: false,
      })
    },
  )
})

test('JSON cache items round trip JSON values and distinguish null from a miss', async (): Promise<void> => {
  const entries = new Map<string, Readonly<Response>>()
  const cache = {
    async match(request: string): Promise<Readonly<Response> | undefined> {
      return entries.get(request)
    },
    // eslint-disable-next-line @typescript-eslint/prefer-readonly-parameter-types -- Cache.put receives a native Response value.
    async put(request: string, response: Readonly<Response>): Promise<void> {
      entries.set(request, response)
    },
  }
  await withGlobals(
    {
      caches: {
        async open(): Promise<typeof cache> {
          return cache
        },
      },
    },
    async () => {
      const values: readonly unknown[] = [{ nested: [true, 3, null], title: 'café ☕' }, ['array', 2], 'text', 42, false, null]
      for (const [index, value] of values.entries()) {
        expect(await Cache.setCacheStorageJsonItem(`/json/${index}`, value)).toStrictEqual({ success: true })
        expect(entries.get(`/json/${index}`)?.headers.get('content-type')).toBe('application/json')
        const response = entries.get(`/json/${index}`)
        const body = await response?.clone().arrayBuffer()
        expect(response?.headers.get('content-length')).toBe(String(body?.byteLength))
        expect(await Cache.getCacheStorageJsonItem(`/json/${index}`)).toStrictEqual({ value })
      }
      expect(await Cache.getCacheStorageJsonItem('/missing')).toBeNull()
    },
  )
})

test('JSON cache reads reject malformed JSON and writes report serialization failures', async (): Promise<void> => {
  const entries = new Map<string, Readonly<Response>>()
  const cache = {
    async match(request: string): Promise<Readonly<Response> | undefined> {
      return entries.get(request)
    },
    // eslint-disable-next-line @typescript-eslint/prefer-readonly-parameter-types -- Cache.put receives a native Response value.
    async put(request: string, response: Readonly<Response>): Promise<void> {
      entries.set(request, response)
    },
  }
  await withGlobals(
    {
      caches: {
        async open(): Promise<typeof cache> {
          return cache
        },
      },
    },
    async () => {
      entries.set('/invalid', new Response('{'))
      await expect(Cache.getCacheStorageJsonItem('/invalid')).rejects.toThrow(SyntaxError)
      expect(await Cache.setCacheStorageJsonItem('/undefined', undefined)).toStrictEqual({
        errorCode: 'CACHE_STORAGE_WRITE_FAILED',
        errorMessage: 'Value is not JSON serializable',
        success: false,
      })
      const circular: { self?: unknown } = {}
      circular.self = circular
      const circularWrite = await Cache.setCacheStorageJsonItem('/circular', circular)
      expect(circularWrite.success).toBe(false)
    },
  )
})
