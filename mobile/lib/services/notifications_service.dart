import 'package:flutter/widgets.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:workmanager/workmanager.dart';

import '../i18n/app_i18n.dart';
import 'rust_bridge.dart';

const String kBgMailCheckTask = 'recursos_upna_mail_check';

@pragma('vm:entry-point')
void callbackDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    try {
      WidgetsFlutterBinding.ensureInitialized();
      await RustBridge.ensureInitialized();
      final session = await RustBridge.invoke('get_session_state') as Map<String, dynamic>;
      if (session['logged_in'] != true) return true;
      final settings = session['settings'] as Map<String, dynamic>?;
      if (settings?['notifications'] == false) return true;

      final i18n = AppI18n();
      await i18n.setLang(settings?['ui_language'] as String? ?? 'es', persist: false);

      final res = await RustBridge.invoke('mail_check_new') as Map<String, dynamic>;
      final newCount = (res['new_count'] ?? 0) as int;
      if (newCount > 0) {
        await NotificationsService.init();
        if (newCount == 1) {
          await NotificationsService.show(
            title: i18n.t('mail.notifSingleTitle', {'subject': res['latest_subject'] ?? ''}),
            body: i18n.t('mail.notifSingleBody', {'from': res['latest_from'] ?? ''}),
            payload: 'mail',
          );
        } else {
          await NotificationsService.show(
            title: i18n.t('mail.notifMultiTitle'),
            body: i18n.t('mail.notifMultiBody', {'count': newCount}),
            payload: 'mail',
          );
        }
      }

      final annRes = await RustBridge.invoke('announcements_check_new') as Map<String, dynamic>;
      final newAnnCount = (annRes['new_count'] ?? 0) as int;
      if (newAnnCount > 0) {
        await NotificationsService.init();
        if (newAnnCount == 1) {
          await NotificationsService.show(
            title: i18n.t('announcements.notifSingleTitle', {'site': annRes['latest_site_title'] ?? ''}),
            body: i18n.t('announcements.notifSingleBody', {'title': annRes['latest_title'] ?? ''}),
            payload: 'announcements',
          );
        } else {
          await NotificationsService.show(
            title: i18n.t('announcements.notifMultiTitle'),
            body: i18n.t('announcements.notifMultiBody', {'count': newAnnCount}),
            payload: 'announcements',
          );
        }
      }

      final assRes = await RustBridge.invoke('assignments_check_new') as Map<String, dynamic>;
      final newAssCount = (assRes['new_count'] ?? 0) as int;
      if (newAssCount > 0) {
        await NotificationsService.init();
        if (newAssCount == 1) {
          await NotificationsService.show(
            title: i18n.t('assignments.notifSingleTitle', {'site': assRes['latest_site_title'] ?? ''}),
            body: i18n.t('assignments.notifSingleBody', {'title': assRes['latest_title'] ?? ''}),
            payload: 'assignments',
          );
        } else {
          await NotificationsService.show(
            title: i18n.t('assignments.notifMultiTitle'),
            body: i18n.t('assignments.notifMultiBody', {'count': newAssCount}),
            payload: 'assignments',
          );
        }
      }
      return true;
    } catch (_) {
      return true;
    }
  });
}

class NotificationsService {
  static final FlutterLocalNotificationsPlugin _plugin = FlutterLocalNotificationsPlugin();
  static bool _initialized = false;
  static void Function(String payload)? _onTap;
  static String? _pendingPayload;

  static void setOnTapHandler(void Function(String payload) handler) {
    _onTap = handler;
    if (_pendingPayload != null) {
      final p = _pendingPayload!;
      _pendingPayload = null;
      handler(p);
    }
  }

  static Future<void> init() async {
    if (_initialized) return;
    const androidInit = AndroidInitializationSettings('@mipmap/ic_launcher');
    const settings = InitializationSettings(android: androidInit);
    await _plugin.initialize(
      settings,
      onDidReceiveNotificationResponse: (resp) {
        final payload = resp.payload;
        if (payload == null || payload.isEmpty) return;
        if (_onTap != null) {
          _onTap!(payload);
        } else {
          _pendingPayload = payload;
        }
      },
    );
    await _plugin
        .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()
        ?.requestNotificationsPermission();
    _initialized = true;
  }

  static Future<void> show({
    required String title,
    required String body,
    String? payload,
  }) async {
    await init();
    const androidDetails = AndroidNotificationDetails(
      'recursos_upna_general',
      'Recursos UPNA',
      channelDescription: 'Descargas, anuncios y correos nuevos de Recursos UPNA',
      importance: Importance.high,
      priority: Priority.high,
    );
    const details = NotificationDetails(android: androidDetails);
    await _plugin.show(
      DateTime.now().millisecondsSinceEpoch.remainder(100000),
      title,
      body,
      details,
      payload: payload,
    );
  }

  static Future<void> registerBackgroundMailSync() async {
    await Workmanager().initialize(callbackDispatcher);
    await Workmanager().registerPeriodicTask(
      kBgMailCheckTask,
      kBgMailCheckTask,
      frequency: const Duration(minutes: 15),
      constraints: Constraints(networkType: NetworkType.connected),
      existingWorkPolicy: ExistingPeriodicWorkPolicy.keep,
    );
  }
}
