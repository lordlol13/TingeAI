package uz.tingeai.argon.notifications

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.service.notification.NotificationListenerService
import androidx.annotation.VisibleForTesting
import java.util.Locale

enum class OemVendor {
    XIAOMI,
    SAMSUNG,
    OPPO_REALME,
    VIVO,
    HUAWEI,
    OTHER
}

internal data class OemIntentSpec(
    val action: String? = null,
    val dataUri: String? = null,
    val componentPackage: String? = null,
    val componentClass: String? = null
) {
    fun toIntent(): Intent {
        return Intent().apply {
            if (action != null) setAction(action)
            if (dataUri != null) data = Uri.parse(dataUri)
            if (componentPackage != null && componentClass != null) {
                component = ComponentName(componentPackage, componentClass)
            }
        }
    }
}

data class NotificationListenerHealthStatus(
    val permissionGranted: Boolean,
    val rebindRequested: Boolean,
    val vendor: OemVendor,
    val batteryOptimizationIgnored: Boolean
)

/**
 * Помощник надёжной фоновой работы на агрессивных OEM-прошивках (Xiaomi HyperOS/MIUI,
 * Samsung OneUI, Oppo/Realme ColorOS, Vivo FuntouchOS, Huawei EMUI/HarmonyOS):
 * - определение производителя;
 * - fallback-защищённые интенты на снятие ограничений батареи и экраны автозапуска;
 * - проверка активности и `NotificationListenerService.requestRebind()` для восстановления слушателя.
 */
object OemBackgroundHelper {

    fun detectOemVendor(): OemVendor = detectOemVendor(Build.MANUFACTURER, Build.BRAND)

    internal fun detectOemVendor(manufacturer: String?, brand: String?): OemVendor {
        val m = manufacturer.orEmpty().trim().lowercase(Locale.US)
        val b = brand.orEmpty().trim().lowercase(Locale.US)
        val combined = "$m $b"
        return when {
            combined.contains("xiaomi") ||
                combined.contains("redmi") ||
                combined.contains("poco") -> OemVendor.XIAOMI
            combined.contains("samsung") -> OemVendor.SAMSUNG
            combined.contains("oppo") ||
                combined.contains("realme") ||
                combined.contains("oneplus") -> OemVendor.OPPO_REALME
            combined.contains("vivo") ||
                combined.contains("iqoo") -> OemVendor.VIVO
            combined.contains("huawei") ||
                combined.contains("honor") -> OemVendor.HUAWEI
            else -> OemVendor.OTHER
        }
    }

    fun isIgnoringBatteryOptimizations(context: Context): Boolean {
        return try {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
            pm.isIgnoringBatteryOptimizations(context.packageName)
        } catch (_: Throwable) {
            false
        }
    }

    internal fun buildBatteryOptimizationSpecs(packageName: String): List<OemIntentSpec> {
        val pkgUri = "package:$packageName"
        return listOf(
            OemIntentSpec(
                action = Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                dataUri = pkgUri
            ),
            OemIntentSpec(action = Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
            OemIntentSpec(
                action = Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                dataUri = pkgUri
            )
        )
    }

    fun buildBatteryOptimizationIntents(packageName: String): List<Intent> {
        return buildBatteryOptimizationSpecs(packageName).map { it.toIntent() }
    }

    internal fun buildOemAutostartSpecs(
        vendor: OemVendor,
        packageName: String
    ): List<OemIntentSpec> {
        val oemComponents = when (vendor) {
            OemVendor.XIAOMI -> listOf(
                "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
                "com.miui.securitycenter" to "com.miui.powercenter.PowerSettings"
            )
            OemVendor.SAMSUNG -> listOf(
                "com.samsung.android.lool" to "com.samsung.android.sm.battery.ui.BatteryActivity",
                "com.samsung.android.lool" to "com.samsung.android.sm.ui.battery.BatteryActivity",
                "com.samsung.android.sm" to "com.samsung.android.sm.ui.battery.BatteryActivity"
            )
            OemVendor.OPPO_REALME -> listOf(
                "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
                "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
                "com.oplus.safecenter" to "com.oplus.safecenter.permission.startup.StartupAppListActivity",
                "com.oppo.safe" to "com.oppo.safe.permission.startup.StartupAppListActivity"
            )
            OemVendor.VIVO -> listOf(
                "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity",
                "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager",
                "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"
            )
            OemVendor.HUAWEI -> listOf(
                "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
                "com.huawei.systemmanager" to "com.huawei.systemmanager.optimize.process.ProtectActivity",
                "com.huawei.systemmanager" to "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity"
            )
            OemVendor.OTHER -> emptyList()
        }

        val specs = ArrayList<OemIntentSpec>(oemComponents.size + 2)
        for ((pkg, cls) in oemComponents) {
            specs.add(OemIntentSpec(componentPackage = pkg, componentClass = cls))
        }
        specs.add(OemIntentSpec(action = Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        specs.add(
            OemIntentSpec(
                action = Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                dataUri = "package:$packageName"
            )
        )
        return specs
    }

    fun buildOemAutostartIntents(
        vendor: OemVendor,
        packageName: String
    ): List<Intent> {
        return buildOemAutostartSpecs(vendor, packageName).map { it.toIntent() }
    }

    fun launchBatteryOptimizationExemption(context: Context): Boolean {
        return launchFirstResolvableIntent(
            context = context,
            candidates = buildBatteryOptimizationIntents(context.packageName)
        )
    }

    fun launchNotificationListenerSettings(context: Context): Boolean {
        val candidates = listOf(
            Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS),
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:${context.packageName}")
            }
        )
        return launchFirstResolvableIntent(context = context, candidates = candidates)
    }

    fun launchOemAutostartSettings(context: Context): Boolean {
        return launchFirstResolvableIntent(
            context = context,
            candidates = buildOemAutostartIntents(detectOemVendor(), context.packageName)
        )
    }

    internal fun launchFirstResolvableSpec(
        candidates: List<OemIntentSpec>,
        canResolve: (OemIntentSpec) -> Boolean,
        startSpec: (OemIntentSpec) -> Unit
    ): Boolean {
        for (spec in candidates) {
            val resolvable = try {
                canResolve(spec)
            } catch (_: Throwable) {
                false
            }
            if (!resolvable) continue
            try {
                startSpec(spec)
                return true
            } catch (_: ActivityNotFoundException) {
                continue
            } catch (_: SecurityException) {
                continue
            } catch (_: IllegalStateException) {
                continue
            } catch (_: RuntimeException) {
                continue
            }
        }
        return false
    }

    internal fun launchFirstResolvableIntent(
        context: Context,
        candidates: List<Intent>
    ): Boolean {
        val pm = context.packageManager
        for (candidate in candidates) {
            val intent = Intent(candidate).apply {
                if (context !is Activity) {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            }
            val resolvable = try {
                pm.resolveActivity(intent, 0) != null
            } catch (_: Throwable) {
                false
            }
            if (!resolvable) continue
            try {
                context.startActivity(intent)
                return true
            } catch (_: ActivityNotFoundException) {
                continue
            } catch (_: SecurityException) {
                continue
            } catch (_: IllegalStateException) {
                continue
            }
        }
        return false
    }

    internal fun isListenerEnabledInSetting(
        enabledListenersSetting: String?,
        packageName: String,
        serviceClassName: String
    ): Boolean {
        val raw = enabledListenersSetting.orEmpty()
        if (raw.isBlank()) return false
        val flattened = "$packageName/$serviceClassName"
        val shortName = if (serviceClassName.startsWith(packageName)) {
            "$packageName/${serviceClassName.removePrefix(packageName)}"
        } else {
            flattened
        }
        return raw.split(':').any { token ->
            val trimmed = token.trim()
            trimmed.equals(flattened, ignoreCase = true) ||
                trimmed.equals(shortName, ignoreCase = true)
        }
    }

    fun isNotificationListenerEnabled(context: Context): Boolean {
        return try {
            val enabled = Settings.Secure.getString(
                context.contentResolver,
                "enabled_notification_listeners"
            )
            isListenerEnabledInSetting(
                enabledListenersSetting = enabled,
                packageName = context.packageName,
                serviceClassName = ArgonNotificationListenerService::class.java.name
            )
        } catch (_: Throwable) {
            false
        }
    }

    fun ensureNotificationListenerBound(context: Context): NotificationListenerHealthStatus {
        val component = ComponentName(context, ArgonNotificationListenerService::class.java)
        return ensureNotificationListenerBoundInternal(
            permissionGranted = isNotificationListenerEnabled(context),
            vendor = detectOemVendor(),
            batteryOptimizationIgnored = isIgnoringBatteryOptimizations(context),
            rebindAction = { NotificationListenerService.requestRebind(component) }
        )
    }

    @VisibleForTesting
    internal fun ensureNotificationListenerBoundInternal(
        permissionGranted: Boolean,
        vendor: OemVendor,
        batteryOptimizationIgnored: Boolean,
        rebindAction: () -> Unit
    ): NotificationListenerHealthStatus {
        var rebindRequested = false
        if (permissionGranted) {
            rebindRequested = runCatching {
                rebindAction()
                true
            }.getOrDefault(false)
        }
        return NotificationListenerHealthStatus(
            permissionGranted = permissionGranted,
            rebindRequested = rebindRequested,
            vendor = vendor,
            batteryOptimizationIgnored = batteryOptimizationIgnored
        )
    }
}
