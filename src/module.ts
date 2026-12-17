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

import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { DatabaseCandidateStore } from './CandidateStore';
import { readStaleEntityCleanupConfig } from './config';
import { DefaultLocationTargetChecker } from './LocationTargetChecker';
import { StaleEntityCleaner } from './StaleEntityCleaner';

/**
 * A catalog module that removes registered locations whose target no longer
 * exists, and orphaned entities, once they have stayed that way for a grace
 * period.
 *
 * @public
 */
export const catalogModuleStaleEntityCleanup = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'stale-entity-cleanup',
  register(env) {
    env.registerInit({
      deps: {
        auth: coreServices.auth,
        catalog: catalogServiceRef,
        config: coreServices.rootConfig,
        database: coreServices.database,
        logger: coreServices.logger,
        scheduler: coreServices.scheduler,
        urlReader: coreServices.urlReader,
      },
      async init({
        auth,
        catalog,
        config,
        database,
        logger,
        scheduler,
        urlReader,
      }) {
        const { options, schedule } = readStaleEntityCleanupConfig(config);

        if (options.orphans.enabled) {
          const orphanStrategy =
            config.getOptionalString('catalog.orphanStrategy') ?? 'delete';
          if (orphanStrategy === 'keep') {
            logger.info(
              'catalog.orphanStrategy is "keep"; orphaned entities will be removed by the stale entity cleanup after the grace period',
            );
          }
        }

        const store = await DatabaseCandidateStore.create(
          await database.getClient(),
        );

        const cleaner = new StaleEntityCleaner({
          catalog,
          getCredentials: () => auth.getOwnServiceCredentials(),
          logger,
          store,
          targetChecker: new DefaultLocationTargetChecker(urlReader),
          options,
        });

        await scheduler.scheduleTask({
          id: 'catalog-stale-entity-cleanup',
          ...schedule,
          fn: async () => {
            await cleaner.run();
          },
        });
      },
    });
  },
});
