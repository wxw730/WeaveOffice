import { createMySqlDatabase } from './database.js'
import { readDatabaseConfig } from './config.js'

const database = createMySqlDatabase(readDatabaseConfig())

try {
  await database.check()
  console.log('MySQL database connection is healthy.')
} finally {
  await database.close()
}
