import type { EditableWeddingContent, Wedding } from '@/types';
import { clock } from '@/utils/clock';
import { createId } from '@/utils/ids';
import type { WeddingService } from '../contracts';
import { ServiceError } from '../errors';
import { getDb, mutate } from './db';
import { clone, simulateRequest } from './network';
import { actorFromSession, requireSession } from './session';

export const mockWeddingService: WeddingService = {
  async getWedding(): Promise<Wedding> {
    // Wedding content is needed for first paint, so it skips simulated latency/failure.
    return clone(getDb().wedding);
  },

  async updateWedding(content: EditableWeddingContent): Promise<Wedding> {
    await simulateRequest();
    const session = requireSession('website.edit');
    if (!content.couple.partnerOne.firstName.trim() || !content.couple.partnerTwo.firstName.trim())
      throw new ServiceError('VALIDATION', 'Both names are required.', { names: 'Both names are required.' });
    if (Number.isNaN(new Date(content.ceremony.start).getTime()))
      throw new ServiceError('VALIDATION', 'The ceremony date is not valid.', { date: 'Invalid date' });
    return mutate((db) => {
      db.wedding = { ...clone(content), id: db.wedding.id };
      db.audit.push({
        id: createId('evt'),
        type: 'website.updated',
        at: new Date(clock.now()).toISOString(),
        actor: actorFromSession(session),
        summary: 'Website content updated',
      });
      return clone(db.wedding);
    });
  },
};
