package __PKG__

import androidx.core.content.FileProvider

// Lets Android's installer read the downloaded update from the app's cache.
class TbmUpdateProvider : FileProvider()
