/*
 * Copyright 2026 The Stale Entity Cleanup Module Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Knex } from 'knex';

/**
 * The reason why an entity is a cleanup candidate.
 */
export type CandidateKind = 'missing-location' | 'orphan';

/**
 * Remembers since when each entity has been a cleanup candidate, so that the
 * grace period survives restarts and is shared between backend instances.
 */
export interface CandidateStore {
  /**
   * Records the current set of candidates of the given kind and returns the
   * time at which each one was first seen. Entries of that kind that are not
   * in the given set are forgotten, which resets their grace period.
   */
  sync(
    kind: CandidateKind,
    entityRefs: string[],
    now: Date,
  ): Promise<Map<string, Date>>;

  /** Forgets the given entries, for example after they have been removed. */
  remove(kind: CandidateKind, entityRefs: string[]): Promise<void>;
}

const TABLE = 'stale_entity_cleanup_candidates';

type Row = {
  kind: string;
  entity_ref: string;
  first_seen_at: Date | string;
};

/**
 * A candidate store backed by the catalog database.
 */
export class DatabaseCandidateStore implements CandidateStore {
  static async create(knex: Knex): Promise<DatabaseCandidateStore> {
    // The module shares the catalog database, so it manages its single table
    // directly instead of running migrations that would mix with the
    // catalog's own migration history.
    if (!(await knex.schema.hasTable(TABLE))) {
      try {
        await knex.schema.createTable(TABLE, table => {
          table.comment(
            'Entities that the stale entity cleanup module may remove once their grace period has passed',
          );
          table.string('kind').notNullable();
          table.string('entity_ref').notNullable();
          table.dateTime('first_seen_at').notNullable();
          table.primary(['kind', 'entity_ref']);
        });
      } catch (error) {
        // Another instance may have created the table at the same time
        if (!(await knex.schema.hasTable(TABLE))) {
          throw error;
        }
      }
    }
    return new DatabaseCandidateStore(knex);
  }

  private constructor(private readonly knex: Knex) {}

  async sync(
    kind: CandidateKind,
    entityRefs: string[],
    now: Date,
  ): Promise<Map<string, Date>> {
    const wanted = new Set(entityRefs);

    return await this.knex.transaction(async tx => {
      const rows = await tx<Row>(TABLE).where({ kind }).select();
      const known = new Map(
        rows.map(r => [r.entity_ref, new Date(r.first_seen_at)]),
      );

      const gone = [...known.keys()].filter(ref => !wanted.has(ref));
      for (let i = 0; i < gone.length; i += 500) {
        await tx<Row>(TABLE)
          .where({ kind })
          .whereIn('entity_ref', gone.slice(i, i + 500))
          .delete();
      }

      const added = [...wanted].filter(ref => !known.has(ref));
      for (let i = 0; i < added.length; i += 500) {
        await tx<Row>(TABLE)
          .insert(
            added.slice(i, i + 500).map(ref => ({
              kind,
              entity_ref: ref,
              first_seen_at: now,
            })),
          )
          .onConflict(['kind', 'entity_ref'])
          .ignore();
      }

      const result = new Map<string, Date>();
      for (const ref of wanted) {
        result.set(ref, known.get(ref) ?? now);
      }
      return result;
    });
  }

  async remove(kind: CandidateKind, entityRefs: string[]): Promise<void> {
    for (let i = 0; i < entityRefs.length; i += 500) {
      await this.knex<Row>(TABLE)
        .where({ kind })
        .whereIn('entity_ref', entityRefs.slice(i, i + 500))
        .delete();
    }
  }
}
