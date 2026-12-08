package __PKG__

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File

class MainActivity : TauriActivity() {
  private var web: WebView? = null
  private var content: View? = null
  private var lastInsets: WindowInsetsCompat? = null
  private var pendingSave: File? = null
  private val saveRequest = 8411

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
