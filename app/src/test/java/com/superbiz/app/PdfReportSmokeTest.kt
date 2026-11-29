package com.superbiz.app

import android.app.Application
import android.graphics.Bitmap
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.superbiz.app.domain.TrialRow
import com.superbiz.app.pdf.A4Report
import com.superbiz.app.pdf.DocPdf
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.io.File

/** يستدعي مولدات PDF بالبيانات الواقعية (عربي، صفحات كثيرة، صورة شخصية) — أي استثناء يفشل الاختبار بأثره الكامل. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PdfReportSmokeTest {
    private val app: Application = ApplicationProvider.getApplicationContext()
    private val dir get() = File(app.cacheDir, "pdf-smoke").apply { mkdirs() }

    private fun avatar(): Bitmap = Bitmap.createBitmap(300, 200, Bitmap.Config.ARGB_8888)

    private val custs = (1..120).map { "عميل رقم $it شركة الأفق للتجارة" to (it * 1_000L + 55) }
    private val prods = (1..90).map { A4Report.let { _ -> com.superbiz.app.data.repo.ReportsRepo.ProductSales("منتج $it حليب المراعي", it * 1.5, it * 700L) } }
    private val trial = (1..40).map { TrialRow("1$it", "حساب $it", "Account $it", it * 100L, it * 40L) }

    private fun docPdf(av: Bitmap?): File = DocPdf.renderReport(
        app, "متجر صقر", "ر.س", av, "آخر 30 يوماً",
        120_000L, 5_000L, 40_000L, 20_000L, 90_000L,
        custs, prods.map { it.name to it.total }, listOf(100L, 200L, 300L, 400L), trial
    )

    private fun a4(av: Bitmap?): File = A4Report.financial(
        app, "متجر صقر", "ر.س", av, "آخر 30 يوماً",
        120_000L, 5_000L, 40_000L, 20_000L, 90_000L, custs, prods, listOf(100L, 200L, 300L, 400L), trial
    )

    @Test fun docPdfNoAvatar() { assertTrue(docPdf(null).length() > 0) }
    @Test fun docPdfWithAvatar() { assertTrue(docPdf(avatar()).length() > 0) }
    @Test fun a4NoAvatar() { assertTrue(a4(null).length() > 0) }
    @Test fun a4WithAvatar() { assertTrue(a4(avatar()).length() > 0) }
    @Test fun docPdfRecycledAvatar() {
        val b = avatar(); b.recycle()
        assertTrue(docPdf(b).length() > 0)
    }
    @Test fun docPdfEmptyData() {
        val f = DocPdf.renderReport(app, "", "ر.س", null, "", 0, 0, 0, 0, 0, emptyList(), emptyList(), emptyList(), emptyList())
        assertTrue(f.length() > 0)
    }
}
