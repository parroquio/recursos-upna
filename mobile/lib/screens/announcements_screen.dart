import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../models/models.dart';
import '../services/haptics.dart';
import '../services/rust_bridge.dart';
import '../state/app_state.dart';

class AnnouncementsScreen extends StatefulWidget {
  final AppState appState;
  final int? subjectId;
  final String? subjectName;

  const AnnouncementsScreen({
    super.key,
    required this.appState,
    this.subjectId,
    this.subjectName,
  });

  @override
  State<AnnouncementsScreen> createState() => AnnouncementsScreenState();
}

class AnnouncementsScreenState extends State<AnnouncementsScreen> {
  static const String _kHideGeneralPrefKey = 'recursos_upna_hide_general_ann';

  List<AnnouncementItem> _items = [];
  bool _loading = true;
  String? _error;
  String _search = '';
  String? _siteFilter;
  String? _resolvedSiteId;
  bool _hideGeneral = false;
  int _lastAnnouncementsRevision = 0;

  bool _isGeneralAnnouncement(AnnouncementItem item) {
    final t = item.siteTitle.trim().toLowerCase();
    return t.isEmpty || t == 'general';
  }

  @override
  void initState() {
    super.initState();
    _lastAnnouncementsRevision = widget.appState.announcementsRevision;
    widget.appState.addListener(_onAppStateChanged);
    _loadHideGeneralPref();
    _load(refresh: false).then((_) => _load(refresh: true));
  }

  @override
  void dispose() {
    widget.appState.removeListener(_onAppStateChanged);
    super.dispose();
  }

  void _onAppStateChanged() {
    if (!mounted) return;
    if (widget.appState.announcementsRevision != _lastAnnouncementsRevision) {
      _lastAnnouncementsRevision = widget.appState.announcementsRevision;
      unawaited(reloadFromCache());
    }
  }

  Future<void> reloadFromCache() async {
    if (!mounted) return;
    await _load(refresh: false);
  }

  Future<void> handleNotificationOpen({String? announcementId}) async {
    if (!mounted) return;
    await _load(refresh: false);
    if (!mounted) return;

    if (announcementId != null && announcementId.isNotEmpty) {
      AnnouncementItem? target = _items.where((a) => a.id == announcementId).firstOrNull;
      if (target == null) {
        await _load(refresh: true);
        if (!mounted) return;
        target = _items.where((a) => a.id == announcementId).firstOrNull;
      } else {
        unawaited(_load(refresh: true));
      }
      if (target != null && mounted) {
        await _openItem(target);
      }
    } else {
      unawaited(_load(refresh: true));
    }
  }

  Future<void> _loadHideGeneralPref() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getBool(_kHideGeneralPrefKey) ?? false;
      if (mounted && saved != _hideGeneral) {
        setState(() => _hideGeneral = saved);
      }
    } catch (_) {}
  }

  Future<void> _toggleHideGeneral(bool next) async {
    Haptics.selection();
    setState(() => _hideGeneral = next);
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool(_kHideGeneralPrefKey, next);
    } catch (_) {}
  }

  Future<void> _load({required bool refresh}) async {
    if (!mounted) return;
    if (_items.isEmpty) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      if (widget.subjectId != null) {
        final res = await RustBridge.invoke('announcements_list_for_subject', {
          'subject_id': widget.subjectId,
          'refresh': refresh,
        }) as Map<String, dynamic>;
        _resolvedSiteId = res['site_id'] as String?;
        final list = ((res['items'] as List?) ?? const [])
            .map((e) => AnnouncementItem.fromJson(e as Map<String, dynamic>))
            .toList();
        if (mounted) {
          setState(() {
            _items = list;
            _loading = false;
            _error = null;
          });
        }
      } else {
        final raw = await RustBridge.invoke('announcements_list', {
          'refresh': refresh,
        }) as List;
        final list = raw
            .map((e) => AnnouncementItem.fromJson(e as Map<String, dynamic>))
            .toList();
        final unread = list.where((a) => !a.isRead).length;
        widget.appState.setAnnouncementsUnreadCount(unread);
        if (mounted) {
          setState(() {
            _items = list;
            _loading = false;
            _error = null;
          });
        }
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          if (_items.isEmpty) {
            _error = e.toString().replaceFirst('Exception: ', '');
          }
        });
      }
    }
  }

  Future<void> _markAllRead() async {
    Haptics.light();
    try {
      final siteId = widget.subjectId != null ? _resolvedSiteId : _siteFilter;
      final unread = await RustBridge.invoke('announcements_mark_all_read', {
        'site_id': siteId,
      }) as int;
      widget.appState.setAnnouncementsUnreadCount(unread);
      setState(() {
        for (final item in _items) {
          if (siteId == null || item.siteId == siteId) {
            item.isRead = true;
          }
        }
      });
    } catch (_) {}
  }

  Future<void> _openItem(AnnouncementItem item) async {
    Haptics.selection();
    if (!item.isRead) {
      setState(() => item.isRead = true);
      try {
        final unread = await RustBridge.invoke('announcements_mark_read', {
          'id': item.id,
          'read': true,
        }) as int;
        widget.appState.setAnnouncementsUnreadCount(unread);
      } catch (_) {}
    }
    if (!mounted) return;
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => AnnouncementDetailScreen(
          item: item,
          appState: widget.appState,
        ),
      ),
    );
  }

  String _formatDate(int ms) {
    if (ms <= 0) return '—';
    final dt = DateTime.fromMillisecondsSinceEpoch(ms);
    return DateFormat('dd MMM yyyy · HH:mm').format(dt);
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final cs = Theme.of(context).colorScheme;

    final siteMap = <String, String>{};
    for (final item in _items) {
      if (widget.subjectId == null && _hideGeneral && _isGeneralAnnouncement(item)) {
        continue;
      }
      if (item.siteId.isNotEmpty && !siteMap.containsKey(item.siteId)) {
        siteMap[item.siteId] = item.siteTitle.isNotEmpty ? item.siteTitle : item.siteId;
      }
    }
    final siteEntries = siteMap.entries.toList()
      ..sort((a, b) => a.value.compareTo(b.value));

    final effectiveSiteFilter =
        (_siteFilter != null && siteMap.containsKey(_siteFilter)) ? _siteFilter : null;

    final filtered = _items.where((a) {
      if (widget.subjectId == null && _hideGeneral && _isGeneralAnnouncement(a)) {
        return false;
      }
      if (widget.subjectId == null && effectiveSiteFilter != null && effectiveSiteFilter.isNotEmpty) {
        if (a.siteId != effectiveSiteFilter) return false;
      }
      if (_search.isNotEmpty) {
        final hay = '${a.title} ${a.siteTitle} ${a.author}'.toLowerCase();
        if (!hay.contains(_search)) return false;
      }
      return true;
    }).toList();

    return Scaffold(
      appBar: AppBar(
        title: Text(
          widget.subjectName ?? i18n.t('announcements.title'),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.done_all),
            tooltip: i18n.t('announcements.markAllRead'),
            onPressed: _markAllRead,
          ),
          IconButton(
            icon: const Icon(Icons.refresh),
            onPressed: () {
              Haptics.light();
              _load(refresh: true);
            },
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
            child: Column(
              children: [
                TextField(
                  onChanged: (v) => setState(() => _search = v.trim().toLowerCase()),
                  decoration: InputDecoration(
                    hintText: i18n.t('announcements.searchHint'),
                    prefixIcon: const Icon(Icons.search, size: 20),
                    isDense: true,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                  ),
                ),
                if (widget.subjectId == null) ...[
                  const SizedBox(height: 4),
                  SwitchListTile(
                    dense: true,
                    visualDensity: VisualDensity.compact,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 4),
                    title: Text(
                      i18n.t('announcements.hideGeneral'),
                      style: const TextStyle(fontSize: 13.5),
                    ),
                    value: _hideGeneral,
                    onChanged: _toggleHideGeneral,
                  ),
                ],
                if (widget.subjectId == null && siteEntries.length > 1) ...[
                  const SizedBox(height: 6),
                  DropdownButtonFormField<String>(
                    initialValue: effectiveSiteFilter ?? '',
                    isExpanded: true,
                    decoration: InputDecoration(
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                    ),
                    items: [
                      DropdownMenuItem(
                        value: '',
                        child: Text(i18n.t('announcements.allSubjects')),
                      ),
                      ...siteEntries.map(
                        (e) => DropdownMenuItem(
                          value: e.key,
                          child: Text(e.value, maxLines: 1, overflow: TextOverflow.ellipsis),
                        ),
                      ),
                    ],
                    onChanged: (v) => setState(() => _siteFilter = (v == null || v.isEmpty) ? null : v),
                  ),
                ],
              ],
            ),
          ),
          Expanded(
            child: _loading && _items.isEmpty
                ? const Center(child: CircularProgressIndicator())
                : _error != null && _items.isEmpty
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Text(_error!, textAlign: TextAlign.center),
                        ),
                      )
                    : RefreshIndicator(
                        onRefresh: () => _load(refresh: true),
                        child: filtered.isEmpty
                            ? ListView(
                                children: [
                                  const SizedBox(height: 80),
                                  Center(
                                    child: Text(
                                      i18n.t('announcements.empty'),
                                      style: TextStyle(color: cs.onSurfaceVariant),
                                    ),
                                  ),
                                ],
                              )
                            : ListView.separated(
                                itemCount: filtered.length,
                                separatorBuilder: (_, __) => const Divider(height: 1),
                                itemBuilder: (_, idx) {
                                  final item = filtered[idx];
                                  return ListTile(
                                    onTap: () => _openItem(item),
                                    leading: CircleAvatar(
                                      backgroundColor: item.isRead
                                          ? cs.surfaceContainerHighest
                                          : cs.primaryContainer,
                                      child: Icon(
                                        Icons.campaign_outlined,
                                        size: 20,
                                        color: item.isRead ? cs.onSurfaceVariant : cs.primary,
                                      ),
                                    ),
                                    title: Text(
                                      item.title.isEmpty ? '(Sin título)' : item.title,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                        fontWeight: item.isRead ? FontWeight.w500 : FontWeight.w700,
                                      ),
                                    ),
                                    subtitle: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        const SizedBox(height: 2),
                                        Text(
                                          item.siteTitle.isNotEmpty ? item.siteTitle : item.siteId,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(
                                            fontSize: 12,
                                            fontWeight: FontWeight.w600,
                                            color: cs.primary,
                                          ),
                                        ),
                                        Text(
                                          '${item.author.isNotEmpty ? "${item.author} · " : ""}${_formatDate(item.createdOnMs)}',
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(fontSize: 11.5, color: cs.onSurfaceVariant),
                                        ),
                                      ],
                                    ),
                                    trailing: !item.isRead
                                        ? Container(
                                            width: 8,
                                            height: 8,
                                            decoration: BoxDecoration(
                                              color: cs.primary,
                                              shape: BoxShape.circle,
                                            ),
                                          )
                                        : null,
                                  );
                                },
                              ),
                      ),
          ),
        ],
      ),
    );
  }
}

class AnnouncementDetailScreen extends StatefulWidget {
  final AnnouncementItem item;
  final AppState appState;

  const AnnouncementDetailScreen({
    super.key,
    required this.item,
    required this.appState,
  });

  @override
  State<AnnouncementDetailScreen> createState() => _AnnouncementDetailScreenState();
}

class _AnnouncementDetailScreenState extends State<AnnouncementDetailScreen> {
  WebViewController? _webCtrl;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_webCtrl != null) return;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final textCol = isDark ? '#eaeaf0' : '#1f2026';
    final bgCol = isDark ? '#18181d' : '#ffffff';
    final linkCol = isDark ? '#ff6b6b' : '#d42022';
    final html = '''
<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  body { font-family: -apple-system, Roboto, sans-serif; font-size: 15px; line-height: 1.55; color: $textCol; background: $bgCol; margin: 0; padding: 14px 16px; word-wrap: break-word; }
  a { color: $linkCol; }
  img { max-width: 100%; height: auto; }
</style>
</head>
<body>${widget.item.bodyHtml}</body>
</html>
''';
    _webCtrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.disabled)
      ..setBackgroundColor(isDark ? const Color(0xFF18181D) : Colors.white)
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (req) {
            final uri = Uri.tryParse(req.url);
            if (uri != null && (uri.scheme == 'http' || uri.scheme == 'https' || uri.scheme == 'mailto')) {
              launchUrl(uri, mode: LaunchMode.externalApplication);
              return NavigationDecision.prevent;
            }
            return NavigationDecision.navigate;
          },
        ),
      )
      ..loadHtmlString(html);
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final cs = Theme.of(context).colorScheme;
    final dateStr = widget.item.createdOnMs > 0
        ? DateFormat('dd MMM yyyy · HH:mm').format(
            DateTime.fromMillisecondsSinceEpoch(widget.item.createdOnMs),
          )
        : '—';

    return Scaffold(
      appBar: AppBar(
        title: Text(
          widget.item.siteTitle.isNotEmpty ? widget.item.siteTitle : i18n.t('announcements.title'),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
            decoration: BoxDecoration(
              color: cs.surfaceContainerLow,
              border: Border(bottom: BorderSide(color: cs.outlineVariant)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  widget.item.title.isEmpty ? '(Sin título)' : widget.item.title,
                  style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 6),
                Text(
                  '${widget.item.author.isNotEmpty ? "${widget.item.author} · " : ""}$dateStr',
                  style: TextStyle(fontSize: 12.5, color: cs.onSurfaceVariant),
                ),
                if (widget.item.attachments.isNotEmpty) ...[
                  const SizedBox(height: 10),
                  Wrap(
                    spacing: 8,
                    runSpacing: 6,
                    children: widget.item.attachments.map((att) {
                      return ActionChip(
                        avatar: const Icon(Icons.attach_file, size: 16),
                        label: Text(att.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                        onPressed: () {
                          final uri = Uri.tryParse(att.url);
                          if (uri != null) {
                            launchUrl(uri, mode: LaunchMode.externalApplication);
                          }
                        },
                      );
                    }).toList(),
                  ),
                ],
              ],
            ),
          ),
          Expanded(
            child: _webCtrl == null
                ? const Center(child: CircularProgressIndicator())
                : WebViewWidget(controller: _webCtrl!),
          ),
        ],
      ),
    );
  }
}
