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

import { UrlReaderService } from '@backstage/backend-plugin-api';
import { isError } from '@backstage/errors';
import { glob } from 'glob';

/**
 * The result of reading a location target again.
 *
 * - `missing`: the target definitely does not exist
 * - `present`: the target exists
 * - `unknown`: the target could not be checked, for example because of a
 *   network error or an unsupported location type
 */
export type LocationTargetState = 'missing' | 'present' | 'unknown';

/**
 * Checks whether a location target still exists.
 */
export interface LocationTargetChecker {
  check(type: string, target: string): Promise<LocationTargetState>;
}

/**
 * Checks `url` locations through the URL reader and `file` locations through
 * the local file system, mirroring how the catalog reads them.
 */
export class DefaultLocationTargetChecker implements LocationTargetChecker {
  constructor(private readonly reader: UrlReaderService) {}

  async check(type: string, target: string): Promise<LocationTargetState> {
    try {
      if (type === 'url') {
        const response = await this.reader.search(target);
        return response.files.length > 0 ? 'present' : 'missing';
      }
      if (type === 'file') {
        const matches = await glob(target, { windowsPathsNoEscape: true });
        return matches.length > 0 ? 'present' : 'missing';
      }
      return 'unknown';
    } catch (error) {
      if (isError(error) && error.name === 'NotFoundError') {
        return 'missing';
      }
      return 'unknown';
    }
  }
}
