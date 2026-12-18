import type { ClientSession } from 'mongoose';
import mongoose from 'mongoose';

type MongoHelloResult = {
  setName?: string;
  msg?: string;
};

export type BusinessSkillTransactionResolver = () => Promise<boolean>;

const transactionSupportByMongoose = new WeakMap<object, Promise<boolean>>();

/**
 * Detects transaction support from MongoDB's public hello response and caches it
 * for the lifetime of the mongoose instance. Replica sets and mongos support the
 * multi-document transaction path; standalone deployments use compensation/CAS.
 */
export async function supportsBusinessSkillTransactions(
  mongooseInstance: typeof mongoose,
): Promise<boolean> {
  const cached = transactionSupportByMongoose.get(mongooseInstance);
  if (cached) return cached;

  const detection = (async (): Promise<boolean> => {
    try {
      const admin = mongooseInstance.connection.db?.admin();
      if (!admin) return false;
      const hello = (await admin.command({ hello: 1 })) as MongoHelloResult;
      return typeof hello.setName === 'string' || hello.msg === 'isdbgrid';
    } catch {
      return false;
    }
  })();
  transactionSupportByMongoose.set(mongooseInstance, detection);
  return detection;
}

export async function runBusinessSkillWrite<T>(
  mongooseInstance: typeof mongoose,
  resolveTransactionSupport: BusinessSkillTransactionResolver,
  operation: (session: ClientSession | undefined) => Promise<T>,
): Promise<T> {
  if (!(await resolveTransactionSupport())) return operation(undefined);

  const session = await mongooseInstance.startSession();
  try {
    let result: T | undefined;
    let completed = false;
    await session.withTransaction(async () => {
      result = await operation(session);
      completed = true;
    });
    if (!completed) throw new Error('Business Skill transaction did not complete');
    return result as T;
  } finally {
    await session.endSession();
  }
}
