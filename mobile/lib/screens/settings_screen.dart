import 'dart:async';

import 'package:flutter/material.dart';

import '../models/models.dart';
import '../services/android_updater.dart';
import '../services/haptics.dart';
import '../services/notifications_service.dart';
import '../state/app_state.dart';

class SettingsScreen extends StatefulWidget {
  final AppState appState;
  const SettingsScreen({super.key, required this.appState});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  late final TextEditingController _userCtrl;
  final TextEditingController _newPassCtrl = TextEditingController();
  late final TextEditingController _firstCtrl;
  late final TextEditingController _lastCtrl;
  late final TextEditingController _sigCtrl;
  Timer? _debounce;
  bool? _ignoringBatteryOpt;

  @override
  void initState() {
    super.initState();
    final s = widget.appState.settings;
    _userCtrl = TextEditingController(text: s?.username ?? '');
    _firstCtrl = TextEditingController(text: s?.mailFirstName ?? '');
    _lastCtrl = TextEditingController(text: s?.mailLastName ?? '');
    _sigCtrl = TextEditingController(text: s?.mailSignature ?? '');
    _refreshBatteryStatus();
  }

  Future<void> _refreshBatteryStatus() async {
    final ignoring = await NotificationsService.isIgnoringBatteryOptimizations();
    if (mounted) setState(() => _ignoringBatteryOpt = ignoring);
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _userCtrl.dispose();
    _newPassCtrl.dispose();
    _firstCtrl.dispose();
    _lastCtrl.dispose();
    _sigCtrl.dispose();
    super.dispose();
  }

  void _scheduleAutoSave() {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 450), _persist);
  }

  Future<void> _persist({UserSettings? override, String? newPassword}) async {
    final base = override ?? widget.appState.settings;
    if (base == null) return;
    final next = base.copyWith(
      username: _userCtrl.text.trim(),
      mailFirstName: _firstCtrl.text.trim(),
      mailLastName: _lastCtrl.text.trim(),
      mailSignature: _sigCtrl.text.trimRight(),
    );
    try {
      await widget.appState.saveSettings(next, newPassword: newPassword);
      if (newPassword != null && newPassword.isNotEmpty && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(widget.appState.i18n.t('settings.passwordUpdated'))),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final s = widget.appState.settings;
    if (s == null) return const SizedBox.shrink();

    final rawUser = _userCtrl.text.trim();
    final local = rawUser.split('@').first.trim();
    final domain = detectMailDomain(rawUser);
    final fullName = '${_firstCtrl.text.trim()} ${_lastCtrl.text.trim()}'.trim();
    final email = '${local.isEmpty ? 'usuario' : local}@$domain';
    final preview = fullName.isNotEmpty ? '$fullName <$email>' : email;

    final up = widget.appState.updater;
    String updateStatusText;
    switch (up.state) {
      case 'checking':
        updateStatusText = i18n.t('updates.checking');
        break;
      case 'downloading':
        updateStatusText = i18n.t('updates.downloading', {'version': up.availableVersion ?? ''});
        break;
      case 'ready':
        updateStatusText = i18n.t('updates.ready', {'version': up.availableVersion ?? ''});
        break;
      case 'up_to_date':
        updateStatusText = i18n.t('updates.upToDate', {'version': kAndroidAppVersion});
        break;
      case 'error':
        updateStatusText = up.error ?? i18n.t('updates.error');
        break;
      default:
        updateStatusText = i18n.t('updates.default');
    }
    final updateBusy = up.state == 'checking' || up.state == 'downloading';

    return Scaffold(
      appBar: AppBar(title: Text(i18n.t('settings.title'))),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(i18n.t('settings.accountSection'), style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.bold)),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _userCtrl,
                    onChanged: (_) {
                      setState(() {});
                      _scheduleAutoSave();
                    },
                    decoration: InputDecoration(labelText: i18n.t('settings.username'), border: const OutlineInputBorder()),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _newPassCtrl,
                    obscureText: true,
                    onSubmitted: (v) {
                      if (v.isNotEmpty) {
                        Haptics.medium();
                        _newPassCtrl.clear();
                        _persist(newPassword: v);
                      }
                    },
                    decoration: InputDecoration(
                      labelText: i18n.t('settings.newPassword'),
                      border: const OutlineInputBorder(),
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(i18n.t('settings.mailSection'), style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.bold)),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _firstCtrl,
                          onChanged: (_) {
                            setState(() {});
                            _scheduleAutoSave();
                          },
                          decoration: InputDecoration(labelText: i18n.t('onboarding.firstName'), border: const OutlineInputBorder()),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: TextField(
                          controller: _lastCtrl,
                          onChanged: (_) {
                            setState(() {});
                            _scheduleAutoSave();
                          },
                          decoration: InputDecoration(labelText: i18n.t('onboarding.lastName'), border: const OutlineInputBorder()),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(i18n.t('onboarding.senderPreview'), style: Theme.of(context).textTheme.labelSmall),
                        const SizedBox(height: 2),
                        Text(preview, style: const TextStyle(fontWeight: FontWeight.bold)),
                      ],
                    ),
                  ),
                  const SizedBox(height: 6),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(i18n.t('settings.signatureEnabled')),
                    subtitle: Text(i18n.t('settings.signatureDesc')),
                    value: s.mailSignatureEnabled,
                    onChanged: (v) {
                      Haptics.selection();
                      _persist(override: s.copyWith(mailSignatureEnabled: v));
                    },
                  ),
                  TextField(
                    controller: _sigCtrl,
                    enabled: s.mailSignatureEnabled,
                    minLines: 3,
                    maxLines: 5,
                    onChanged: (_) => _scheduleAutoSave(),
                    decoration: InputDecoration(labelText: i18n.t('settings.signatureText'), border: const OutlineInputBorder()),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(i18n.t('settings.systemSection'), style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.bold)),
                  const SizedBox(height: 6),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(i18n.t('settings.keepSession')),
                    subtitle: Text(i18n.t('settings.keepSessionDesc')),
                    value: s.keepSession,
                    onChanged: (v) {
                      Haptics.selection();
                      _persist(override: s.copyWith(keepSession: v));
                    },
                  ),
                  const Divider(height: 1),
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(i18n.t('settings.notifications'), style: Theme.of(context).textTheme.bodyLarge),
                              Text(i18n.t('settings.notificationsDesc'), style: Theme.of(context).textTheme.bodySmall),
                            ],
                          ),
                        ),
                        OutlinedButton(
                          onPressed: () async {
                            Haptics.medium();
                            await NotificationsService.show(
                              title: i18n.t('app.name'),
                              body: i18n.t('settings.testNotifBody'),
                            );
                            if (context.mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(content: Text(i18n.t('settings.notifSent'))),
                              );
                            }
                          },
                          child: Text(i18n.t('settings.testNotif')),
                        ),
                        const SizedBox(width: 6),
                        Switch(
                          value: s.notifications,
                          onChanged: (v) {
                            Haptics.selection();
                            _persist(override: s.copyWith(notifications: v));
                          },
                        ),
                      ],
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.only(left: 12),
                    child: Column(
                      children: [
                        SwitchListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          title: Text(i18n.t('settings.notifAnnouncements')),
                          subtitle: Text(i18n.t('settings.notifAnnouncementsDesc')),
                          value: s.notifAnnouncements,
                          onChanged: s.notifications
                              ? (v) {
                                  Haptics.selection();
                                  _persist(override: s.copyWith(notifAnnouncements: v));
                                }
                              : null,
                        ),
                        SwitchListTile(
                          dense: true,
                          contentPadding: const EdgeInsets.only(left: 16),
                          title: Text(i18n.t('settings.notifAnnouncementsGeneral')),
                          subtitle: Text(i18n.t('settings.notifAnnouncementsGeneralDesc')),
                          value: s.notifAnnouncementsGeneral,
                          onChanged: (s.notifications && s.notifAnnouncements)
                              ? (v) {
                                  Haptics.selection();
                                  _persist(override: s.copyWith(notifAnnouncementsGeneral: v));
                                }
                              : null,
                        ),
                        SwitchListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          title: Text(i18n.t('settings.notifAssignments')),
                          subtitle: Text(i18n.t('settings.notifAssignmentsDesc')),
                          value: s.notifAssignments,
                          onChanged: s.notifications
                              ? (v) {
                                  Haptics.selection();
                                  _persist(override: s.copyWith(notifAssignments: v));
                                }
                              : null,
                        ),
                        SwitchListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          title: Text(i18n.t('settings.notifDueSoon')),
                          subtitle: Text(i18n.t('settings.notifDueSoonDesc')),
                          value: s.notifDueSoon,
                          onChanged: s.notifications
                              ? (v) {
                                  Haptics.selection();
                                  _persist(override: s.copyWith(notifDueSoon: v));
                                }
                              : null,
                        ),
                        SwitchListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          title: Text(i18n.t('settings.notifMail')),
                          subtitle: Text(i18n.t('settings.notifMailDesc')),
                          value: s.notifMail,
                          onChanged: s.notifications
                              ? (v) {
                                  Haptics.selection();
                                  _persist(override: s.copyWith(notifMail: v));
                                }
                              : null,
                        ),
                        SwitchListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          title: Text(i18n.t('settings.notifInternalMail')),
                          subtitle: Text(i18n.t('settings.notifInternalMailDesc')),
                          value: s.notifInternalMail,
                          onChanged: s.notifications
                              ? (v) {
                                  Haptics.selection();
                                  _persist(override: s.copyWith(notifInternalMail: v));
                                }
                              : null,
                        ),
                        SwitchListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          title: Text(i18n.t('settings.notifDownloads')),
                          subtitle: Text(i18n.t('settings.notifDownloadsDesc')),
                          value: s.notifDownloads,
                          onChanged: s.notifications
                              ? (v) {
                                  Haptics.selection();
                                  _persist(override: s.copyWith(notifDownloads: v));
                                }
                              : null,
                        ),
                      ],
                    ),
                  ),
                  const Divider(height: 1),
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(i18n.t('settings.batteryTitle'), style: Theme.of(context).textTheme.bodyLarge),
                              Text(
                                _ignoringBatteryOpt == true
                                    ? i18n.t('settings.batteryUnrestricted')
                                    : i18n.t('settings.batteryDesc'),
                                style: Theme.of(context).textTheme.bodySmall,
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 8),
                        OutlinedButton(
                          onPressed: () async {
                            Haptics.light();
                            await NotificationsService.openBatteryOptimizationSettings();
                            await Future<void>.delayed(const Duration(seconds: 1));
                            await _refreshBatteryStatus();
                          },
                          child: Text(i18n.t('settings.batteryOpenBtn')),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    initialValue: i18n.lang,
                    decoration: InputDecoration(labelText: i18n.t('settings.language'), border: const OutlineInputBorder()),
                    items: const [
                      DropdownMenuItem(value: 'es', child: Text('Castellano')),
                      DropdownMenuItem(value: 'eu', child: Text('Euskara')),
                      DropdownMenuItem(value: 'en', child: Text('English')),
                    ],
                    onChanged: (v) {
                      if (v != null) {
                        Haptics.selection();
                        widget.appState.setLanguage(v);
                        _persist(override: s.copyWith(uiLanguage: v));
                      }
                    },
                  ),
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    initialValue: s.theme,
                    decoration: InputDecoration(labelText: i18n.t('settings.theme'), border: const OutlineInputBorder()),
                    items: [
                      DropdownMenuItem(value: 'system', child: Text(i18n.t('settings.themeSystem'))),
                      DropdownMenuItem(value: 'dark', child: Text(i18n.t('settings.themeDark'))),
                      DropdownMenuItem(value: 'light', child: Text(i18n.t('settings.themeLight'))),
                    ],
                    onChanged: (v) {
                      if (v != null) {
                        Haptics.selection();
                        _persist(override: s.copyWith(theme: v));
                      }
                    },
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(i18n.t('updates.title'), style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.bold)),
                      const Chip(label: Text('v$kAndroidAppVersion'), visualDensity: VisualDensity.compact),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(updateStatusText, style: Theme.of(context).textTheme.bodySmall),
                  const SizedBox(height: 12),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      OutlinedButton(
                        onPressed: updateBusy
                            ? null
                            : () {
                                Haptics.light();
                                up.checkAndDownload(force: true);
                              },
                        child: Text(i18n.t('updates.checkBtn')),
                      ),
                      if (up.state == 'ready')
                        FilledButton(
                          onPressed: () async {
                            Haptics.medium();
                            try {
                              await up.installDownloadedApk();
                            } catch (e) {
                              if (context.mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                                );
                              }
                            }
                          },
                          child: Text(i18n.t('updates.installBtn')),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),
          OutlinedButton.icon(
            icon: const Icon(Icons.logout, color: Colors.redAccent),
            label: Text(i18n.t('settings.logout'), style: const TextStyle(color: Colors.redAccent)),
            onPressed: () {
              Haptics.heavy();
              widget.appState.logout();
            },
          ),
          const SizedBox(height: 24),
        ],
      ),
    );
  }
}
