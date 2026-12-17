// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez

package __PKG__

import android.Manifest
import android.app.Activity
import android.content.ContentUris
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.io.FileOutputStream
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : TauriActivity() {
  private var web: WebView? = null
  private var content: View? = null
  private var lastInsets: WindowInsetsCompat? = null
  private var pendingSave: File? = null
  private var pendingReplaceSrc: File? = null
  private var pendingReplaceUri: Uri? = null
  private var pendingReplaceLocalPath: String = ""
  private val saveRequest = 8411
  private val openRequest = 8412
  private val dictRequest = 8413
  private val bibleRequest = 8414
  private val linkRequest = 8415
  private val storagePermRequest = 8416
  private val replaceSaveRequest = 8417
  private var pendingDictKind = ""
  private val openDicts = HashMap<String, ParcelFileDescriptor>()

  override fun onCreate(savedInstanceState: Bundle?) {
    WindowCompat.setDecorFitsSystemWindows(window, false)
    super.onCreate(savedInstanceState)
    window.decorView.setBackgroundColor(Color.parseColor("#111318"))
    @Suppress("DEPRECATION") window.navigationBarColor = Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    val c = findViewById<View>(android.R.id.content)
    content = c
    ViewCompat.setOnApplyWindowInsetsListener(c) { v, insets ->
      lastInsets = insets
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val bottom = if (ime.bottom > 0) ime.bottom else bars.bottom
      v.setPadding(bars.left, bars.top, bars.right, bottom)
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(c)
  }

  override fun onWebViewCreate(webView: WebView) {
    web = webView
    webView.setBackgroundColor(Color.parseColor("#111318"))
    webView.addJavascriptInterface(Bars(), "TbmBars")
    webView.addJavascriptInterface(Files(), "TbmFiles")
  }

  override fun onResume() {
    super.onResume()
    js("window.__tbmCheckCorrections && window.__tbmCheckCorrections()")
  }

  @Deprecated("Deprecated in Java")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == openRequest) {
      val picked = data?.data
      if (resultCode == Activity.RESULT_OK && picked != null) importPicked(picked)
      return
    }
    if (requestCode == bibleRequest) {
      if (resultCode == Activity.RESULT_OK && data != null) biblePicked(data)
      else js("window.__tbmBiblePicked && window.__tbmBiblePicked('[]')")
      return
    }
    if (requestCode == linkRequest) {
      val picked = data?.data
      if (resultCode == Activity.RESULT_OK && picked != null) linkPicked(picked)
      return
    }
    if (requestCode == dictRequest) {
      val picked = data?.data
      if (resultCode == Activity.RESULT_OK && picked != null) dictPicked(pendingDictKind, picked)
      return
    }
    if (requestCode == replaceSaveRequest) {
      val src = pendingReplaceSrc
      val uri = data?.data
      if (resultCode != Activity.RESULT_OK || uri == null || src == null) {
        pendingReplaceSrc = null
        pendingReplaceUri = null
        pendingReplaceLocalPath = ""
        js("window.__tbmSaved && window.__tbmSaved('cancelled')")
        return
      }
      pendingReplaceUri = uri
      val targetName = displayName(uri, src.name)
      val localPath = resolveLocalProjectFile(uri)?.absolutePath ?: ""
      pendingReplaceLocalPath = localPath
      js("window.__tbmConfirmReplace && window.__tbmConfirmReplace(" + JSONObject.quote(targetName) + "," + JSONObject.quote(localPath) + ")")
      return
    }
    if (requestCode != saveRequest) return
    val src = pendingSave
    pendingSave = null
    val uri = data?.data
    if (resultCode != Activity.RESULT_OK || uri == null || src == null) {
      js("window.__tbmSaved && window.__tbmSaved('cancelled')")
      return
    }
    Thread {
      try {
        copyFileToUri(src, uri, false)
        js("window.__tbmSaved && window.__tbmSaved('saved')")
      } catch (_: Exception) {
        js("window.__tbmSaved && window.__tbmSaved('failed')")
      }
    }.start()
  }

  private fun copyFileToUri(src: File, uri: Uri, allowLocalFastPath: Boolean) {
    if (allowLocalFastPath) {
      val target = resolveLocalProjectFile(uri)
      if (target != null) {
        if (target.canonicalFile == src.canonicalFile) return
        val parent = target.parentFile
        val tmp = if (parent != null) File(parent, ".tbm_save_${System.currentTimeMillis()}.tmp") else null
        var moved = false
        if (tmp != null) {
          try {
            FileOutputStream(tmp).use { out ->
              src.inputStream().use { it.copyTo(out) }
              out.flush()
              try { out.fd.sync() } catch (_: Exception) {}
            }
            if (tmp.renameTo(target)) {
              moved = true
            } else {
              tmp.delete()
            }
          } catch (e: Exception) {
            tmp.delete()
            throw e
          }
        }
        if (!moved) {
          FileOutputStream(target, false).use { out ->
            src.inputStream().use { it.copyTo(out) }
            out.flush()
            try { out.fd.sync() } catch (_: Exception) {}
          }
        }
        val low = target.name.lowercase()
        if (low.endsWith(".tbm") || low.endsWith(".bib")) {
          File(target.absolutePath + "-wal").delete()
          File(target.absolutePath + "-shm").delete()
          File(target.absolutePath + "-journal").delete()
        }
        return
      }
    }
    val stream = try {
      contentResolver.openOutputStream(uri, "wt")
    } catch (_: IllegalArgumentException) {
      contentResolver.openOutputStream(uri, "w")
    } catch (_: UnsupportedOperationException) {
      contentResolver.openOutputStream(uri, "w")
    } ?: throw Exception("no output stream")
    stream.use { out ->
      src.inputStream().use { it.copyTo(out) }
      out.flush()
    }
  }

  private fun js(code: String) = runOnUiThread { web?.evaluateJavascript(code, null) }

  private fun isAllFilesGranted(): Boolean {
    return if (Build.VERSION.SDK_INT >= 30) {
      Environment.isExternalStorageManager()
    } else if (Build.VERSION.SDK_INT >= 23) {
      checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
    } else {
      true
    }
  }

  @Suppress("DEPRECATION")
  private fun queryMediaDataPath(contentUri: Uri, selection: String?, selectionArgs: Array<String>?): String? {
    return try {
      contentResolver.query(contentUri, arrayOf(MediaStore.MediaColumns.DATA), selection, selectionArgs, null)?.use { c ->
        if (c.moveToFirst()) {
          val idx = c.getColumnIndex(MediaStore.MediaColumns.DATA)
          if (idx >= 0 && !c.isNull(idx)) c.getString(idx) else null
        } else null
      }
    } catch (_: Exception) {
      null
    }
  }

  @Suppress("DEPRECATION")
  private fun resolveLocalProjectFile(uri: Uri): File? {
    if (!isAllFilesGranted()) return null
    var candidate: File? = null
    try {
      if (uri.scheme.equals("file", ignoreCase = true)) {
        candidate = uri.path?.let { File(it) }
      } else if (DocumentsContract.isDocumentUri(this, uri)) {
        val docId = DocumentsContract.getDocumentId(uri)
        when (uri.authority) {
          "com.android.externalstorage.documents" -> {
            val parts = docId.split(":", limit = 2)
            val vol = parts[0]
            val rel = if (parts.size > 1) parts[1] else ""
            candidate = when {
              vol.equals("primary", ignoreCase = true) -> {
                val root = Environment.getExternalStorageDirectory()
                if (rel.isEmpty()) root else File(root, rel)
              }
              vol.equals("home", ignoreCase = true) -> {
                val docs = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS)
                if (rel.isEmpty()) docs else File(docs, rel)
              }
              else -> if (rel.isEmpty()) File("/storage/$vol") else File("/storage/$vol/$rel")
            }
          }
          "com.android.providers.downloads.documents" -> {
            if (docId.startsWith("raw:")) {
              candidate = File(docId.removePrefix("raw:"))
            } else {
              val idPart = docId.removePrefix("msf:")
              if (idPart.toLongOrNull() != null) {
                val path = queryMediaDataPath(MediaStore.Files.getContentUri("external"), "_id=?", arrayOf(idPart))
                  ?: if (Build.VERSION.SDK_INT >= 29) {
                    queryMediaDataPath(MediaStore.Downloads.EXTERNAL_CONTENT_URI, "_id=?", arrayOf(idPart))
                  } else null
                if (!path.isNullOrEmpty()) candidate = File(path)
              }
            }
          }
          "com.android.providers.media.documents" -> {
            val parts = docId.split(":", limit = 2)
            if (parts.size == 2) {
              val path = queryMediaDataPath(MediaStore.Files.getContentUri("external"), "_id=?", arrayOf(parts[1]))
              if (!path.isNullOrEmpty()) candidate = File(path)
            }
          }
        }
      }
      if (candidate == null) {
        val dataPath = queryMediaDataPath(uri, null, null)
        if (!dataPath.isNullOrEmpty()) candidate = File(dataPath)
      }
    } catch (_: Exception) {
      candidate = null
    }
    return if (candidate != null && candidate.isFile && candidate.canRead() && candidate.canWrite()) candidate else null
  }

  // Opens a picked project directly in place when possible (All files access),
  // otherwise copies it into the app's cache on a background thread and hands
  // the path to the app, which moves it into its projects folder.
  private fun importPicked(uri: android.net.Uri) {
    Thread {
      try {
        var name = "project.tbm"
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
          if (c.moveToFirst() && !c.isNull(0)) name = c.getString(0)
        }
        name = name.replace(Regex("[\\\\/:*?\"<>|]"), "_")
        val low = name.lowercase()
        val bible = listOf(".ont", ".ot", ".nt", ".usfm", ".sfm", ".zip").any { low.endsWith(it) }
        if (!low.endsWith(".tbm") && !low.endsWith(".bib") && !bible) {
          js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote("Choose a .tbm or .bib project file (picked: " + name + ")") + ")")
          return@Thread
        }
        if (!bible) {
          val localFile = resolveLocalProjectFile(uri)
          if (localFile != null) {
            js("window.__tbmPicked && window.__tbmPicked(" + JSONObject.quote(localFile.absolutePath) + "," + JSONObject.quote(localFile.name) + ",true)")
            return@Thread
          }
        }
        val dir = File(cacheDir, "import")
        dir.mkdirs()
        val out = File(dir, name)
        contentResolver.openInputStream(uri)?.use { input -> out.outputStream().use { input.copyTo(it) } }
          ?: throw Exception("cannot read the file")
        if (bible) {
          // A Bible text (theWord module, USFM or a zip), not a project: the
          // app explains and offers a new project with it as the Source text.
          js("window.__tbmNotProject && window.__tbmNotProject(" + JSONObject.quote(out.absolutePath) + "," + JSONObject.quote(name) + ")")
          return@Thread
        }
        js("window.__tbmPicked && window.__tbmPicked(" + JSONObject.quote(out.absolutePath) + "," + JSONObject.quote(name) + ",false)")
      } catch (e: Exception) {
        js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote(e.message ?: "unknown error") + ")")
      }
    }.start()
  }

  private fun displayName(uri: android.net.Uri, fallback: String = "dictionary.dct.twm"): String {
    var name = fallback
    try {
      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst() && !c.isNull(0)) name = c.getString(0)
      }
    } catch (_: Exception) {}
    return name.replace(Regex("[\\\\/:*?\"<>|]"), "_")
  }

  // Opens a dictionary where it lies (no copy) and gives SQLite a path to it.
  private fun openInPlace(kind: String, uri: android.net.Uri): String {
    val pfd = contentResolver.openFileDescriptor(uri, "r") ?: throw Exception("cannot open the file")
    openDicts.remove(kind)?.let { try { it.close() } catch (_: Exception) {} }
    openDicts[kind] = pfd
    return "/proc/self/fd/" + pfd.fd
  }

  // A dictionary is read in place, so one copy on the phone can serve every app
  // that reads it; a .zip is unpacked by the app into its own storage.
  private fun dictPicked(kind: String, uri: android.net.Uri) {
    Thread {
      try {
        val name = displayName(uri)
        val low = name.lowercase()
        if (low.endsWith(".zip")) {
          val dir = File(cacheDir, "import")
          dir.mkdirs()
          val out = File(dir, name)
          contentResolver.openInputStream(uri)?.use { input -> out.outputStream().use { input.copyTo(it) } }
            ?: throw Exception("cannot read the file")
          js("window.__tbmDictPicked && window.__tbmDictPicked(" + JSONObject.quote(kind) + "," + JSONObject.quote(out.absolutePath) + "," + JSONObject.quote(name) + ",'')")
          return@Thread
        }
        if (!low.endsWith(".twm")) {
          js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote("Choose a theWord dictionary (.dct.twm or .zip), picked: " + name) + ")")
          return@Thread
        }
        try {
          contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: Exception) {}
        val path = openInPlace(kind, uri)
        js("window.__tbmDictPicked && window.__tbmDictPicked(" + JSONObject.quote(kind) + "," + JSONObject.quote(path) + "," + JSONObject.quote(name) + "," + JSONObject.quote(uri.toString()) + ")")
      } catch (e: Exception) {
        js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote(e.message ?: "unknown error") + ")")
      }
    }.start()
  }

  // A project linked as association memory is read in place (live and read-only),
  // like a dictionary; the app keeps the permission to reopen it.
  private fun linkPicked(uri: android.net.Uri) {
    Thread {
      try {
        val name = displayName(uri, "project.tbm")
        val low = name.lowercase()
        if (!low.endsWith(".tbm") && !low.endsWith(".bib")) {
          js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote("Choose a .tbm or .bib project (picked: " + name + ")") + ")")
          return@Thread
        }
        try {
          contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: Exception) {}
        val path = openInPlace("link:" + uri.toString(), uri)
        js("window.__tbmLinkedPicked && window.__tbmLinkedPicked(" + JSONObject.quote(path) + "," + JSONObject.quote(name) + "," + JSONObject.quote(uri.toString()) + ")")
      } catch (e: Exception) {
        js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote(e.message ?: "unknown error") + ")")
      }
    }.start()
  }

  // Bible files for Project settings -> Texts (a theWord module, USFM files or
  // a .zip): each is copied into the app's cache on a background thread and
  // the list of copies goes to the app as JSON.
  private fun biblePicked(data: Intent) {
    Thread {
      try {
        val uris = ArrayList<android.net.Uri>()
        val clip = data.clipData
        if (clip != null) {
          for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
        } else {
          data.data?.let { uris.add(it) }
        }
        val dir = File(cacheDir, "bible-import")
        dir.mkdirs()
        val list = org.json.JSONArray()
        for ((i, uri) in uris.withIndex()) {
          val name = displayName(uri, "bible.usfm")
          val out = File(dir, System.currentTimeMillis().toString() + "_" + i + "_" + name)
          contentResolver.openInputStream(uri)?.use { input -> out.outputStream().use { input.copyTo(it) } }
            ?: throw Exception("cannot read " + name)
          val item = JSONObject()
          item.put("name", name)
          item.put("path", out.absolutePath)
          list.put(item)
        }
        js("window.__tbmBiblePicked && window.__tbmBiblePicked(" + JSONObject.quote(list.toString()) + ")")
      } catch (e: Exception) {
        js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote(e.message ?: "unknown error") + ")")
      }
    }.start()
  }

  inner class Bars {
    @JavascriptInterface
    fun set(color: String, lightBackground: Boolean) {
      runOnUiThread {
        try {
          window.decorView.setBackgroundColor(Color.parseColor(color))
          val c = WindowCompat.getInsetsController(window, window.decorView)
          c.isAppearanceLightStatusBars = lightBackground
          c.isAppearanceLightNavigationBars = lightBackground
        } catch (_: Exception) {}
      }
    }
  }

  inner class Files {
    @JavascriptInterface
    fun pickDictionary(kind: String) {
      runOnUiThread {
        try {
          pendingDictKind = kind
          val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
          }
          @Suppress("DEPRECATION") startActivityForResult(i, dictRequest)
        } catch (e: Exception) {
          js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote(e.message ?: "no file picker") + ")")
        }
      }
    }

    // Reopens a dictionary chosen earlier (the app keeps the permission).
    @JavascriptInterface
    fun openDictionary(kind: String, uri: String): String {
      return try { openInPlace(kind, android.net.Uri.parse(uri)) } catch (e: Exception) { "" }
    }

    // Hands a downloaded update to Android's installer (Android asks the user to confirm).
    @JavascriptInterface
    fun installUpdate(path: String): String {
      return try {
        val f = File(path).canonicalFile
        val dir = File(cacheDir, "updates").canonicalFile
        if (!f.isFile || f.parentFile != dir) return "Update file not found."
        if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
          runOnUiThread {
            try {
              startActivity(Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                android.net.Uri.parse("package:" + packageName)))
            } catch (_: Exception) {}
          }
          return "needs-permission"
        }
        val uri = androidx.core.content.FileProvider.getUriForFile(this@MainActivity, packageName + ".updates", f)
        runOnUiThread {
          try {
            startActivity(Intent(Intent.ACTION_VIEW).apply {
              setDataAndType(uri, "application/vnd.android.package-archive")
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            })
          } catch (_: Exception) {}
        }
        "ok"
      } catch (e: Exception) { e.message ?: "install failed" }
    }

    @JavascriptInterface
    fun pickLinkedProject() {
      runOnUiThread {
        try {
          val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
          }
          @Suppress("DEPRECATION") startActivityForResult(i, linkRequest)
        } catch (e: Exception) {
          js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote(e.message ?: "no file picker") + ")")
        }
      }
    }

    @JavascriptInterface
    fun pickBibleFiles() {
      runOnUiThread {
        try {
          val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
          }
          @Suppress("DEPRECATION") startActivityForResult(i, bibleRequest)
        } catch (e: Exception) {
          js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote(e.message ?: "no file picker") + ")")
        }
      }
    }

    @JavascriptInterface
    fun hasAllFilesAccess(): Boolean = isAllFilesGranted()

    @JavascriptInterface
    fun requestAllFilesAccess() {
      runOnUiThread {
        try {
          if (Build.VERSION.SDK_INT >= 30) {
            try {
              startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
            } catch (_: Exception) {
              startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
            }
          } else if (Build.VERSION.SDK_INT >= 23) {
            requestPermissions(
              arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE),
              storagePermRequest
            )
          }
        } catch (_: Exception) {}
      }
    }

    @JavascriptInterface
    @Suppress("DEPRECATION")
    fun defaultProjectsDir(): String {
      if (!isAllFilesGranted()) return ""
      return try {
        val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), "The Bible Maker")
        dir.mkdirs()
        if (dir.isDirectory && dir.canWrite()) dir.absolutePath else ""
      } catch (_: Exception) {
        ""
      }
    }

    @JavascriptInterface
    fun pickProject() {
      runOnUiThread {
        try {
          val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
          }
          @Suppress("DEPRECATION") startActivityForResult(i, openRequest)
        } catch (e: Exception) {
          js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote(e.message ?: "no file picker") + ")")
        }
      }
    }

    @JavascriptInterface
    fun saveAs(path: String, name: String) {
      runOnUiThread {
        try {
          val f = File(path).canonicalFile
          if (!f.isFile) {
            js("window.__tbmSaved && window.__tbmSaved('failed')")
            return@runOnUiThread
          }
          pendingSave = f
          val i = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/octet-stream"
            putExtra(Intent.EXTRA_TITLE, name)
          }
          @Suppress("DEPRECATION") startActivityForResult(i, saveRequest)
        } catch (_: Exception) {
          pendingSave = null
          js("window.__tbmSaved && window.__tbmSaved('failed')")
        }
      }
    }

    @JavascriptInterface
    fun saveAsReplace(path: String, name: String) {
      runOnUiThread {
        try {
          val f = File(path).canonicalFile
          if (!f.isFile) {
            js("window.__tbmSaved && window.__tbmSaved('failed')")
            return@runOnUiThread
          }
          pendingReplaceSrc = f
          pendingReplaceUri = null
          pendingReplaceLocalPath = ""
          val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
          }
          @Suppress("DEPRECATION") startActivityForResult(i, replaceSaveRequest)
        } catch (_: Exception) {
          pendingReplaceSrc = null
          pendingReplaceUri = null
          pendingReplaceLocalPath = ""
          js("window.__tbmSaved && window.__tbmSaved('failed')")
        }
      }
    }

    @JavascriptInterface
    fun confirmReplaceSave(confirmed: Boolean) {
      val src = pendingReplaceSrc
      val uri = pendingReplaceUri
      pendingReplaceSrc = null
      pendingReplaceUri = null
      pendingReplaceLocalPath = ""
      if (!confirmed || src == null || uri == null) {
        js("window.__tbmSaved && window.__tbmSaved('cancelled')")
        return
      }
      Thread {
        try {
          copyFileToUri(src, uri, true)
          js("window.__tbmSaved && window.__tbmSaved('replaced')")
        } catch (e: Exception) {
          val msg = "failed: " + (e.message ?: "could not write file")
          js("window.__tbmSaved && window.__tbmSaved(" + JSONObject.quote(msg) + ")")
        }
      }.start()
    }

    @JavascriptInterface
    fun listTimotheosCorrections(): String {
      val arr = JSONArray()
      val seen = HashSet<String>()
      try {
        @Suppress("DEPRECATION")
        val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), "TBM-Corrections")
        if (dir.isDirectory) {
          val list = dir.listFiles { f -> f.isFile && f.name.endsWith(".json", ignoreCase = true) }
          list?.sortedBy { it.name }?.forEach { f ->
            try {
              val text = f.readText(Charsets.UTF_8)
              if (text.isNotBlank()) {
                seen.add(f.name)
                arr.put(JSONObject().apply {
                  put("fileName", f.name)
                  put("uri", "")
                  put("content", text)
                })
              }
            } catch (_: Exception) {}
          }
        }
      } catch (_: Exception) {}

      if (Build.VERSION.SDK_INT >= 29) {
        try {
          val collection = MediaStore.Files.getContentUri("external")
          val proj = arrayOf(
            MediaStore.Files.FileColumns._ID,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.RELATIVE_PATH
          )
          val sel = "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ? AND ${MediaStore.MediaColumns.DISPLAY_NAME} LIKE ?"
          val args = arrayOf("%Documents/TBM-Corrections%", "%.json")
          contentResolver.query(collection, proj, sel, args, "${MediaStore.MediaColumns.DATE_ADDED} ASC")?.use { c ->
            val idIdx = c.getColumnIndexOrThrow(MediaStore.Files.FileColumns._ID)
            val nameIdx = c.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
            while (c.moveToNext()) {
              val id = c.getLong(idIdx)
              val name = c.getString(nameIdx) ?: continue
              if (seen.contains(name)) continue
              val uri = ContentUris.withAppendedId(collection, id)
              try {
                val text = contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: continue
                if (text.isNotBlank()) {
                  seen.add(name)
                  arr.put(JSONObject().apply {
                    put("fileName", name)
                    put("uri", uri.toString())
                    put("content", text)
                  })
                }
              } catch (_: Exception) {}
            }
          }
        } catch (_: Exception) {}
      }
      return arr.toString()
    }

    @JavascriptInterface
    fun deleteTimotheosCorrection(fileName: String, uriStr: String): String {
      var deleted = false
      if (uriStr.isNotBlank()) {
        try {
          if (contentResolver.delete(Uri.parse(uriStr), null, null) > 0) deleted = true
        } catch (_: Exception) {}
      }
      if (!deleted && fileName.isNotBlank()) {
        try {
          @Suppress("DEPRECATION")
          val f = File(File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), "TBM-Corrections"), fileName)
          if (f.isFile && f.delete()) deleted = true
        } catch (_: Exception) {}
      }
      return if (deleted) "ok" else "kept"
    }
  }
}
