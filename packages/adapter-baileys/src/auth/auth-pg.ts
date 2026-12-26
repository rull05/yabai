import { BufferJSON, initAuthCreds, proto } from 'baileys'
import pg from 'pg'

import type { AuthenticationCreds, AuthenticationState, SignalDataTypeMap } from 'baileys'

const { Pool } = pg

const TABLE_NAME = 'baileys_auth_store'

interface AuthLogger {
  debug(message: string, ...args: unknown[]): void
  error(message: string, ...args: unknown[]): void
}

/**
 * Stores the full authentication state in PostgreSQL.
 * SQL equivalent of useMultiFileAuthState.
 */
export const usePostgresAuthState = async (
  connectionString: string,
  logger: AuthLogger,
): Promise<{
  state: AuthenticationState
  saveCreds: () => Promise<void>
}> => {
  const pool = new Pool({ connectionString })

  const ensureTable = async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
  }

  try {
    await ensureTable()
    logger.debug('Connected to PostgreSQL for authentication')
  } catch (error) {
    logger.error('Failed to initialize PostgreSQL auth store', error)
    throw error
  }

  const writeData = async (key: string, data: any): Promise<void> => {
    const value = JSON.stringify(data, BufferJSON.replacer)
    await pool.query(
      `
      INSERT INTO ${TABLE_NAME} (key, value)
      VALUES ($1, $2)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
      `,
      [key, value],
    )
  }

  const readData = async <T = unknown>(key: string): Promise<T | null> => {
    try {
      const result = await pool.query<{ value: string }>(
        `SELECT value FROM ${TABLE_NAME} WHERE key = $1;`,
        [key],
      )

      if (result.rows.length === 0) return null
      if (!result.rows[0]) return null
      return JSON.parse(result.rows[0].value, BufferJSON.reviver) as T
    } catch {
      return null
    }
  }

  const removeData = async (key: string): Promise<void> => {
    try {
      await pool.query(`DELETE FROM ${TABLE_NAME} WHERE key = $1;`, [key])
    } catch {
      // ignore
    }
  }

  const creds: AuthenticationCreds =
    (await readData<AuthenticationCreds>('creds')) || initAuthCreds()

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data: {
            [_: string]: SignalDataTypeMap[typeof type]
          } = {}

          await Promise.all(
            ids.map(async (id) => {
              let value = await readData(`${type}-${id}`)

              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value as any)
              }

              data[id] = value as SignalDataTypeMap[typeof type]
            }),
          )

          return data
        },

        set: async (data) => {
          const tasks: Promise<void>[] = []

          for (const category in data) {
            for (const id in data[category as keyof SignalDataTypeMap]) {
              const value = data[category as keyof SignalDataTypeMap]![id]
              const key = `${category}-${id}`

              tasks.push(value ? writeData(key, value) : removeData(key))
            }
          }

          await Promise.all(tasks)
        },
      },
    },

    saveCreds: async () => {
      return writeData('creds', creds)
    },
  }
}