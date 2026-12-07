import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../models/models.dart';
import '../services/notifications_service.dart';
import '../services/updater_service.dart';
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

  @override
  void initState() {
    super.initState();
    final s = widget.appState.settings;
    _userCtrl = TextEditingController(text: s?.username ?? '');
    _firstCtrl = TextEditingController(text: s?.mailFirstName ?? '');
    _lastCtrl = TextEditingController(text: s?.mailLastName ?? '');
    _sigCtrl = TextEditingController(text: s?.mailSignature ?? '');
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

    return Scaffold(
      appBar: AppBar(title: Text(i18n.t('settings.title'))),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          // Account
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

          // Mail settings (auto-detected domain, no domain dropdown)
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
                    onChanged: (v) => _persist(override: s.copyWith(mailSignatureEnabled: v)),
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

          // System & Appearance (auto-save, test notification inline)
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
                    onChanged: (v) => _persist(override: s.copyWith(keepSession: v)),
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
                          onChanged: (v) => _persist(override: s.copyWith(notifications: v)),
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
                      if (v != null) _persist(override: s.copyWith(theme: v));
                    },
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),

          // Updates
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(i18n.t('settings.updatesSection'), style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.bold)),
                      Chip(label: Text('v${widget.appState.updateInfo.currentVersion}')),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(() {
                    final u = widget.appState.updateInfo;
                    switch (u.state) {
                      case 'checking':
                        return i18n.t('settings.checkingUpdates');
                      case 'downloading':
                        return i18n.t('settings.downloadingUpdate', {'version': u.availableVersion ?? ''});
                      case 'ready':
                        return i18n.t('settings.updateReady', {'version': u.availableVersion ?? ''});
                      case 'up_to_date':
                        return i18n.t('settings.upToDate', {'version': u.currentVersion});
                      case 'error':
                        return u.error ?? 'Error';
                      default:
                        return i18n.t('settings.upToDate', {'version': u.currentVersion});
                    }
                  }(), style: Theme.of(context).textTheme.bodySmall),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: widget.appState.updateInfo.state == 'checking' ||
                                  widget.appState.updateInfo.state == 'downloading'
                              ? null
                              : () {
                                  HapticFeedback.lightImpact();
                                  widget.appState.checkForUpdates();
                                },
                          child: Text(i18n.t('settings.checkUpdates')),
                        ),
                      ),
                      if (widget.appState.updateInfo.state == 'ready' &&
                          widget.appState.updateInfo.downloadedApkPath != null) ...[
                        const SizedBox(width: 8),
                        Expanded(
                          child: FilledButton(
                            onPressed: () {
                              HapticFeedback.mediumImpact();
                              AndroidUpdaterService.installApk(widget.appState.updateInfo.downloadedApkPath!);
                            },
                            child: Text(i18n.t('settings.installUpdate')),
                          ),
                        ),
                      ],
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
              HapticFeedback.mediumImpact();
              widget.appState.logout();
            },
          ),
          const SizedBox(height: 24),
        ],
      ),
    );
  }
}
