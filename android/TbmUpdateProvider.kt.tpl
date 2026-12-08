// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez

package __PKG__

import androidx.core.content.FileProvider

// Lets Android's installer read the downloaded update from the app's cache.
class TbmUpdateProvider : FileProvider()
