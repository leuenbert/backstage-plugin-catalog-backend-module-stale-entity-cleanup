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

import { HumanDuration } from '@backstage/types';
import { SchedulerServiceTaskScheduleDefinitionConfig } from '@backstage/backend-plugin-api';

export interface Config {
  catalog?: {
    /**
     * Configuration for the stale entity cleanup module.
     */
    staleEntityCleanup?: {
      /**
       * When true, candidates are only logged and nothing is removed.
       * Defaults to false.
       */
      dryRun?: boolean;

      /**
       * How long an entity must stay stale before it is removed. The time is
       * tracked across restarts. Defaults to 24 hours.
       */
      gracePeriod?: HumanDuration | string;

      /**
       * The maximum number of removals in a single run. Defaults to 50.
       */
      maxDeletionsPerRun?: number;

      /**
       * If more than this fraction (0 to 1) of the registered locations are
       * broken at the same time, no locations are removed in that run. This
       * protects against mass removal when an integration has an outage or
       * its credentials expire, which some providers report as "not found".
       * Defaults to 0.5.
       */
      maxBrokenLocationRatio?: number;

      /**
       * How often the cleanup runs. Defaults to every 30 minutes.
       */
      schedule?: SchedulerServiceTaskScheduleDefinitionConfig;

      locations?: {
        /**
         * Remove registered locations whose target no longer exists.
         * Defaults to true.
         */
        enabled?: boolean;
        /**
         * Before removing a location, read its target again to confirm that
         * it is still missing. Only `url` and `file` locations can be
         * confirmed; others are kept when this is enabled. Defaults to true.
         */
        verifyTarget?: boolean;
      };

      orphans?: {
        /**
         * Remove entities that are marked as orphaned. Only has an effect
         * when `catalog.orphanStrategy` is `keep`, as the catalog otherwise
         * removes orphans by itself. Defaults to true.
         */
        enabled?: boolean;
      };
    };
  };
}
