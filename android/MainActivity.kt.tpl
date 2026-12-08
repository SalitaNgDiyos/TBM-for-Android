package __PKG__

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import org.json.JSONObject

class MainActivity : TauriActivity() {
  private var web: WebView? = null
  private var content: View? = null
  private var lastInsets: WindowInsetsCompat? = null
  private var pendingSave: File? = null
  private val saveRequest = 8411
  private val openRequest = 8412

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

  @Deprecated("Deprecated in Java")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == openRequest) {
      val picked = data?.data
      if (resultCode == Activity.RESULT_OK && picked != null) importPicked(picked)
      return
    }
    if (requestCode != saveRequest) return
    val src = pendingSave
    pendingSave = null
    val uri = data?.data
    if (resultCode != Activity.RESULT_OK || uri == null || src == null) {
      web?.evaluateJavascript("window.__tbmSaved && window.__tbmSaved('cancelled')", null)
      return
    }
    try {
      contentResolver.openOutputStream(uri)?.use { out -> src.inputStream().use { it.copyTo(out) } }
        ?: throw Exception("no output stream")
      web?.evaluateJavascript("window.__tbmSaved && window.__tbmSaved('saved')", null)
    } catch (e: Exception) {
      web?.evaluateJavascript("window.__tbmSaved && window.__tbmSaved('failed')", null)
    }
  }

  private fun js(code: String) = runOnUiThread { web?.evaluateJavascript(code, null) }

  // Copies the picked project into the app's cache on a background thread
  // (a large project never passes through the web view), then hands the path
  // to the app, which moves it into its projects folder.
  private fun importPicked(uri: android.net.Uri) {
    Thread {
      try {
        var name = "project.tbm"
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
          if (c.moveToFirst() && !c.isNull(0)) name = c.getString(0)
        }
        name = name.replace(Regex("[\\\\/:*?\"<>|]"), "_")
        val low = name.lowercase()
        if (!low.endsWith(".tbm") && !low.endsWith(".bib")) {
          js("window.__tbmPickFailed && window.__tbmPickFailed(" + JSONObject.quote("Choose a .tbm or .bib project file (picked: " + name + ")") + ")")
          return@Thread
        }
        val dir = File(cacheDir, "import")
        dir.mkdirs()
        val out = File(dir, name)
        contentResolver.openInputStream(uri)?.use { input -> out.outputStream().use { input.copyTo(it) } }
          ?: throw Exception("cannot read the file")
        js("window.__tbmPicked && window.__tbmPicked(" + JSONObject.quote(out.absolutePath) + "," + JSONObject.quote(name) + ")")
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
            web?.evaluateJavascript("window.__tbmSaved && window.__tbmSaved('failed')", null)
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
          web?.evaluateJavascript("window.__tbmSaved && window.__tbmSaved('failed')", null)
        }
      }
    }
  }
}
