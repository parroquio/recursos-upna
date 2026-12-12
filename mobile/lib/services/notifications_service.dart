import 'dart:ui';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:workmanager/workmanager.dart';

import '../i18n/app_i18n.dart';
import 'rust_bridge.dart';

const String kBgMailCheckTask = 'recursos_upna_mail_check';
const String kNotificationChannelId = 'recursos_upna_general';
const String kNotificationChannelName = 'Recursos UPNA';
const String kNotificationChannelDesc =
    'Descargas, anuncios, tareas y correos nuevos de Recursos UPNA';

@pragma('vm:entry-point')
void callbackDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    try {
      WidgetsFlutterBinding.ensureInitialized();
      DartPluginRegistrant.ensureInitialized();
      await RustBridge.ensureInitialized();
      final session = await RustBridge.invoke('get_session_state') as Map<String, dynamic>;
      if (session['logged_in'] != true) return true;
      final settings = session['settings'] as Map<String, dynamic>?;
      if (settings?['notifications'] == false) return true;

      final i18n = AppI18n();
      await i18n.setLang(settings?['ui_language'] as String? ?? 'es', persist: false);

      // Initialize local notifications without requesting runtime permission
      // (there is no Activity attached in a WorkManager background isolate).
      await NotificationsService.init(requestPermission: false);

      try {
        final res = await RustBridge.invoke('mail_check_new') as Map<String, dynamic>;
        final newCount = (res['new_count'] ?? 0) as int;
        if (newCount > 0 && settings?['notif_mail'] != false) {
          if (newCount == 1) {
            final uid = res['latest_uid'];
            await NotificationsService.show(
              title: i18n.t('mail.notifSingleTitle', {'subject': res['latest_subject'] ?? ''}),
              body: i18n.t('mail.notifSingleBody', {'from': res['latest_from'] ?? ''}),
              payload: uid != null ? 'mail:$uid' : 'mail',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('mail.notifMultiTitle'),
              body: i18n.t('mail.notifMultiBody', {'count': newCount}),
              payload: 'mail',
            );
          }
        }
      } catch (_) {}

      try {
        final annRes = await RustBridge.invoke('announcements_check_new') as Map<String, dynamic>;
        final newAnnCount = (annRes['new_count'] ?? 0) as int;
        if (newAnnCount > 0 && settings?['notif_announcements'] != false) {
          if (newAnnCount == 1) {
            final latestId = annRes['latest_id'] as String?;
            await NotificationsService.show(
              title: i18n.t('announcements.notifSingleTitle', {'site': annRes['latest_site_title'] ?? ''}),
              body: i18n.t('announcements.notifSingleBody', {'title': annRes['latest_title'] ?? ''}),
              payload: (latestId != null && latestId.isNotEmpty) ? 'announcement:$latestId' : 'announcements',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('announcements.notifMultiTitle'),
              body: i18n.t('announcements.notifMultiBody', {'count': newAnnCount}),
              payload: 'announcements',
            );
          }
        }
      } catch (_) {}

      try {
        final assRes = await RustBridge.invoke('assignments_check_new') as Map<String, dynamic>;
        final newAssCount = (assRes['new_count'] ?? 0) as int;
        if (newAssCount > 0 && settings?['notif_assignments'] != false) {
          if (newAssCount == 1) {
            final latestId = assRes['latest_id'] as String?;
            await NotificationsService.show(
              title: i18n.t('assignments.notifSingleTitle', {'site': assRes['latest_site_title'] ?? ''}),
              body: i18n.t('assignments.notifSingleBody', {'title': assRes['latest_title'] ?? ''}),
              payload: (latestId != null && latestId.isNotEmpty) ? 'assignment:$latestId' : 'assignments',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('assignments.notifMultiTitle'),
              body: i18n.t('assignments.notifMultiBody', {'count': newAssCount}),
              payload: 'assignments',
            );
          }
        }

        final dueSoonCount = (assRes['due_soon_count'] ?? 0) as int;
        if (dueSoonCount > 0 && settings?['notif_due_soon'] != false) {
          if (dueSoonCount == 1) {
            final dueId = assRes['due_soon_latest_id'] as String?;
            await NotificationsService.show(
              title: i18n.t('assignments.dueSoonSingleTitle', {'site': assRes['due_soon_latest_site_title'] ?? ''}),
              body: i18n.t('assignments.dueSoonSingleBody', {'title': assRes['due_soon_latest_title'] ?? ''}),
              payload: (dueId != null && dueId.isNotEmpty) ? 'assignment:$dueId' : 'assignments',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('assignments.dueSoonMultiTitle'),
              body: i18n.t('assignments.dueSoonMultiBody', {'count': dueSoonCount}),
              payload: 'assignments',
            );
          }
        }
      } catch (_) {}

      try {
        final imRes = await RustBridge.invoke('internal_mail_check_new') as Map<String, dynamic>;
        final newImCount = (imRes['new_count'] ?? 0) as int;
        if (newImCount > 0 && settings?['notif_internal_mail'] != false) {
          final subId = imRes['latest_subject_id'];
          final folderUuid = (imRes['latest_folder_uuid'] ?? '') as String;
          final msgId = imRes['latest_message_id'];
          if (newImCount == 1) {
            final rawTitle = ((imRes['latest_title'] ?? '') as String).trim();
            await NotificationsService.show(
              title: i18n.t('internalMail.notifSingleTitle', {'subject': imRes['latest_subject_name'] ?? ''}),
              body: i18n.t('internalMail.notifSingleBody', {
                'title': rawTitle.isEmpty ? i18n.t('internalMail.noSubject') : rawTitle,
                'from': imRes['latest_from'] ?? '',
              }),
              payload: subId != null ? 'internal_mail:$subId:$folderUuid:${msgId ?? ''}' : 'files',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('internalMail.notifMultiTitle'),
              body: i18n.t('internalMail.notifMultiBody', {'count': newImCount}),
              payload: subId != null ? 'internal_mail:$subId:$folderUuid:' : 'files',
            );
          }
        }
      } catch (_) {}

      return true;
    } catch (_) {
      return true;
    }
  });
}

class NotificationsService {
  static final FlutterLocalNotificationsPlugin _plugin = FlutterLocalNotificationsPlugin();
  static const MethodChannel _systemChannel = MethodChannel('com.recursosupna.app/system');
  static bool _initialized = false;
  static bool _launchDetailsChecked = false;
  static int _idCounter = 0;
  static void Function(String payload)? _onTap;
  static String? _pendingPayload;

  static void _dispatchTap(String? payload) {
    if (payload == null || payload.isEmpty) return;
    if (_onTap != null) {
      _onTap!(payload);
    } else {
      _pendingPayload = payload;
    }
  }

  static Future<bool> isIgnoringBatteryOptimizations() async {
    try {
      final res = await _systemChannel.invokeMethod<bool>('isIgnoringBatteryOptimizations');
      return res ?? true;
    } catch (_) {
      return true;
    }
  }

  static Future<void> openBatteryOptimizationSettings() async {
    try {
      await _systemChannel.invokeMethod<bool>('openBatteryOptimizationSettings');
    } catch (_) {}
  }

  static void setOnTapHandler(void Function(String payload) handler) {
    _onTap = handler;
    if (_pendingPayload != null) {
      final p = _pendingPayload!;
      _pendingPayload = null;
      handler(p);
    }
  }

  static Future<void> init({bool requestPermission = true}) async {
    if (!_initialized) {
      const androidInit = AndroidInitializationSettings('@mipmap/ic_launcher');
      const settings = InitializationSettings(android: androidInit);
      await _plugin.initialize(
        settings,
        onDidReceiveNotificationResponse: (resp) {
          _dispatchTap(resp.payload);
        },
      );
      final androidImpl = _plugin
          .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
      await androidImpl?.createNotificationChannel(
        const AndroidNotificationChannel(
          kNotificationChannelId,
          kNotificationChannelName,
          description: kNotificationChannelDesc,
          importance: Importance.high,
        ),
      );
      _initialized = true;
    }
    if (requestPermission && !_launchDetailsChecked) {
      _launchDetailsChecked = true;
      try {
        final launchDetails = await _plugin.getNotificationAppLaunchDetails();
        if (launchDetails?.didNotificationLaunchApp == true) {
          _dispatchTap(launchDetails?.notificationResponse?.payload);
        }
      } catch (_) {}
    }
    if (requestPermission) {
      try {
        await _plugin
            .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()
            ?.requestNotificationsPermission();
      } catch (_) {}
    }
  }

  static Future<void> show({
    required String title,
    required String body,
    String? payload,
  }) async {
    await init(requestPermission: false);
    const androidDetails = AndroidNotificationDetails(
      kNotificationChannelId,
      kNotificationChannelName,
      channelDescription: kNotificationChannelDesc,
      importance: Importance.high,
      priority: Priority.high,
    );
    const details = NotificationDetails(android: androidDetails);
    _idCounter = (_idCounter + 1) % 1000;
    final id = (DateTime.now().millisecondsSinceEpoch.remainder(90000)) + _idCounter;
    await _plugin.show(
      id,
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
      existingWorkPolicy: ExistingPeriodicWorkPolicy.update,
    );
  }
}
