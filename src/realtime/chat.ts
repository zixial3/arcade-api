import type { ChatMessage } from '@zixial3/arcade-core';
import { ObjectId } from 'mongodb';
import type { ChatMessageDoc, Database } from '../db.js';

const HISTORY_LENGTH = 50;

const toMessage = (doc: ChatMessageDoc): ChatMessage => ({
  id: doc._id.toHexString(),
  userId: doc.userId.toHexString(),
  username: doc.username,
  hasAvatar: doc.hasAvatar,
  text: doc.text,
  sentAt: doc.sentAt.toISOString(),
});

/** The site-wide chat room. Messages are stored permanently in MongoDB. */
export class ChatService {
  constructor(private readonly db: Database) {}

  /** The latest messages, oldest first. */
  async history(): Promise<ChatMessage[]> {
    const docs = await this.db.chat.find().sort({ sentAt: -1 }).limit(HISTORY_LENGTH).toArray();
    return docs.reverse().map(toMessage);
  }

  async add(
    author: { id: string; username: string; hasAvatar: boolean },
    text: string,
  ): Promise<ChatMessage> {
    const doc: ChatMessageDoc = {
      _id: new ObjectId(),
      userId: new ObjectId(author.id),
      username: author.username,
      hasAvatar: author.hasAvatar,
      text,
      sentAt: new Date(),
    };
    await this.db.chat.insertOne(doc);
    return toMessage(doc);
  }
}
