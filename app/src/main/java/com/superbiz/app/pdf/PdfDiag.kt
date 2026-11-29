package com.superbiz.app.pdf

import android.content.Context
import java.io.File

/** تشخيص فشل PDF: يعرض نوع الخطأ للمستخدم ويحفظ الأثر الكامل في files/last_pdf_error.txt */
object PdfDiag {
    fun brief(e: Throwable): String =
        (e.javaClass.simpleName + ": " + (e.message ?: "")).take(90)

    fun record(context: Context, e: Throwable) {
        runCatching {
            File(context.filesDir, "last_pdf_error.txt").writeText(android.util.Log.getStackTraceString(e))
        }
    }

    /** نص آخر خطأ محفوظ أو null */
    fun last(context: Context): String? = runCatching {
        File(context.filesDir, "last_pdf_error.txt").takeIf { it.exists() }?.readText()?.take(4000)
    }.getOrNull()
}
