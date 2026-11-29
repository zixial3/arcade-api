/**
 * Runs the API against a throwaway in-memory MongoDB, for local development
 * without an Atlas cluster. Data is lost when the process stops.
 */
import { MongoMemoryServer } from 'mongodb-memory-server';

const mongo = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongo.getUri();
console.log(`In-memory MongoDB at ${process.env.MONGODB_URI}`);

await import('../src/index.js');
