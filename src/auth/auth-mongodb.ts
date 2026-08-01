import { BufferJSON, initAuthCreds, proto } from 'baileys'
import { MongoClient, type Collection, type Document, type WithId } from 'mongodb'

import type { AuthenticationCreds, AuthenticationState, SignalDataTypeMap } from 'baileys'

interface AuthLogger {
  debug(message: string, ...args: unknown[]): void
  error(message: string, ...args: unknown[]): void
}

export type MongoUri =
  | string
  | {
      isSrv?: boolean
      username: string
      password: string
      host: string
      port?: number
    }

interface AuthDocument extends WithId<Document> {
  filename: string
  identifier: string
  datajson: string
}

/**
 * Connect to MongoDB and return a collection
 */
const connectToMongoDB = async (
  mongoUri: MongoUri,
  logger: AuthLogger,
  database = process.env.BOT_SESSION_NAME || 'sessions',
  collectionName = process.env.MONGO_AUTH_COLLECTION || 'auth',
): Promise<Collection<AuthDocument>> => {
  if (!mongoUri) {
    throw new Error(
      'Invalid MongoDB URI. Please provide a URI string or a configuration object.',
    )
  }

  let uri: string

  if (typeof mongoUri === 'string') {
    uri = mongoUri
  } else {
    const { isSrv, username, password, host, port } = mongoUri
    uri = `mongodb${isSrv ? '+srv' : ''}://${username}:${password}@${host}${
      port ? `:${port}` : ''
    }`
  }

  logger.debug(`Connecting to MongoDB: ${uri}`)

  try {
    const client = new MongoClient(uri)
    await client.connect()

    logger.debug('Successfully connected to MongoDB')

    return client.db(database).collection<AuthDocument>(collectionName)
  } catch (error) {
    logger.error('Failed to connect to MongoDB', error)
    throw error
  }
}

/**
 * MongoDB-backed Baileys authentication state
 * SQL / file equivalent of useMultiFileAuthState
 */
export const useMongoDBAuthState = async (
  mongoUri: MongoUri,
  logger: AuthLogger,
  identifier = 'default',
  database?: string,
): Promise<{
  state: AuthenticationState
  saveCreds: () => Promise<void>
  removeCreds: () => Promise<void>
}> => {
  const collection = await connectToMongoDB(mongoUri, logger, database)

  const fixFileName = (file?: string) =>
    file?.replace(/\//g, '__')?.replace(/:/g, '-') ?? ''

  const readData = async <T = unknown>(fileName: string): Promise<T | null> => {
    try {
      const doc = await collection.findOne({
        filename: fixFileName(fileName),
        identifier,
      })

      return doc ? (JSON.parse(doc.datajson, BufferJSON.reviver) as T) : null
    } catch (error) {
      logger.error(`Failed to read data: ${fileName}`, error)
      return null
    }
  }

  const writeData = async (data: any, fileName: string): Promise<void> => {
    try {
      await collection.updateOne(
        {
          filename: fixFileName(fileName),
          identifier,
        },
        {
          $set: {
            filename: fixFileName(fileName),
            identifier,
            datajson: JSON.stringify(data, BufferJSON.replacer),
          },
        },
        { upsert: true },
      )
    } catch (error) {
      logger.error(`Failed to write data: ${fileName}`, error)
      throw error
    }
  }

  const removeData = async (fileName: string): Promise<void> => {
    try {
      await collection.deleteOne({
        filename: fixFileName(fileName),
        identifier,
      })
    } catch (error) {
      logger.error(`Failed to delete data: ${fileName}`, error)
      throw error
    }
  }

  const clearAll = async (): Promise<void> => {
    try {
      await collection.deleteMany({ identifier })
    } catch (error) {
      logger.error(`Failed to delete all data for identifier: ${identifier}`, error)
      throw error
    }
  }

  const creds: AuthenticationCreds =
    (await readData<AuthenticationCreds>('creds.json')) || initAuthCreds()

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
              let value = await readData(`${type}-${id}.json`)

              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value)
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
              const file = `${category}-${id}.json`

              tasks.push(value ? writeData(value, file) : removeData(file))
            }
          }

          await Promise.all(tasks)
        },
      },
    },

    saveCreds: async () => {
      await writeData(creds, 'creds.json')
    },

    removeCreds: clearAll,
  }
}