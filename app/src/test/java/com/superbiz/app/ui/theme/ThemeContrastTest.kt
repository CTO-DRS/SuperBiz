package com.superbiz.app.ui.theme

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.pow

/** WCAG: كل لوحة × (فاتح/داكن) تحقق حدود التباين للنص والتمييز وألوان الحالة. */
class ThemeContrastTest {
    private fun lin(v: Float): Double { val d = v.toDouble(); return if (d <= 0.03928) d / 12.92 else ((d + 0.055) / 1.055).pow(2.4) }
    private fun lum(c: Color) = 0.2126 * lin(c.red) + 0.7152 * lin(c.green) + 0.0722 * lin(c.blue)
    private fun ratio(a: Color, b: Color): Double {
        val x = lum(a); val y = lum(b)
        return (maxOf(x, y) + 0.05) / (minOf(x, y) + 0.05)
    }

    @Test fun allPalettesMeetContrast() {
        val bad = mutableListOf<String>()
        for (pal in ACCENT_PALETTES) for (dark in listOf(true, false)) {
            val g = glassFor(dark, pal)
            val tag = "$pal/${if (dark) "dark" else "light"}"
            fun need(name: String, fg: Color, bg: Color, min: Double) {
                val r = ratio(fg, bg)
                if (r < min) bad += "$tag $name %.2f < $min".format(r)
            }
            need("textPrimary", g.textPrimary, g.bgBase, 7.0)
            need("textSecondary", g.textSecondary, g.bgBase, 4.5)
            need("accent-on-bg", g.accent, g.bgBase, 3.0)
            need("white-on-accent", Color.White, g.accent, 3.0)
            need("white-on-deep", Color.White, g.accentDeep, 4.5)
            need("green", g.green, g.bgBase, 3.0)
            need("red", g.red, g.bgBase, 3.0)
            need("amber", g.amber, g.bgBase, 3.0)
            need("cyan", g.cyan, g.bgBase, 3.0)
            need("pink", g.pink, g.bgBase, 3.0)
            need("blue", g.blue, g.bgBase, 3.0)
            need("vio", g.vio, g.bgBase, 3.0)
        }
        assertTrue(bad.joinToString("\n"), bad.isEmpty())
    }
}
