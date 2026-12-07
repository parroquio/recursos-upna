import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../state/app_state.dart';

class CatalogScreen extends StatefulWidget {
  final AppState appState;
  const CatalogScreen({super.key, required this.appState});

  @override
  State<CatalogScreen> createState() => _CatalogScreenState();
}

class _CatalogScreenState extends State<CatalogScreen> {
  String _search = '';
  String _degree = '';
  String _year = '';
  String _lang = '';

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final degrees = widget.appState.allSubjects.map((s) => s.degree).toSet().toList()..sort();
    final hasFilter = _search.isNotEmpty || _degree.isNotEmpty || _year.isNotEmpty || _lang.isNotEmpty;

    final filtered = hasFilter
        ? widget.appState.allSubjects.where((s) {
            if (_degree.isNotEmpty && s.degree != _degree) return false;
            if (_year.isNotEmpty && s.yearLevel.toString() != _year) return false;
            if (_lang.isNotEmpty && s.languageCode.toString() != _lang) return false;
            if (_search.isNotEmpty) {
              final q = _search.toLowerCase();
              if (!s.name.toLowerCase().contains(q) &&
                  !s.code.toLowerCase().contains(q) &&
                  !s.degree.toLowerCase().contains(q)) {
                return false;
              }
            }
            return true;
          }).toList()
        : const [];

    return Scaffold(
      appBar: AppBar(title: Text(i18n.t('catalog.title'))),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: Column(
              children: [
                TextField(
                  onChanged: (v) => setState(() => _search = v.trim()),
                  decoration: InputDecoration(
                    prefixIcon: const Icon(Icons.search),
                    hintText: i18n.t('catalog.searchHint'),
                    isDense: true,
                    border: const OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  initialValue: _degree,
                  isExpanded: true,
                  decoration: const InputDecoration(isDense: true, border: OutlineInputBorder()),
                  items: [
                    DropdownMenuItem(value: '', child: Text(i18n.t('catalog.allDegrees'))),
                    for (final d in degrees)
                      DropdownMenuItem(
                        value: d,
                        child: Text(d, maxLines: 1, overflow: TextOverflow.ellipsis),
                      ),
                  ],
                  onChanged: (v) => setState(() => _degree = v ?? ''),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: _year,
                        isExpanded: true,
                        decoration: const InputDecoration(isDense: true, border: OutlineInputBorder()),
                        items: [
                          DropdownMenuItem(value: '', child: Text(i18n.t('catalog.allYears'))),
                          for (int y = 1; y <= 6; y++)
                            DropdownMenuItem(
                              value: '$y',
                              child: Text(i18n.t('catalog.yearOption', {'year': y})),
                            ),
                        ],
                        onChanged: (v) => setState(() => _year = v ?? ''),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: _lang,
                        isExpanded: true,
                        decoration: const InputDecoration(isDense: true, border: OutlineInputBorder()),
                        items: [
                          DropdownMenuItem(value: '', child: Text(i18n.t('catalog.allLangs'))),
                          for (final l in widget.appState.languages)
                            DropdownMenuItem(
                              value: '${l.code}',
                              child: Text('${i18n.translateCatalogLang(l.code, l.name)} (${l.code})'),
                            ),
                        ],
                        onChanged: (v) => setState(() => _lang = v ?? ''),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: !hasFilter
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(28),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.search, size: 48, color: Theme.of(context).colorScheme.outline),
                          const SizedBox(height: 12),
                          Text(i18n.t('catalog.promptTitle'), style: Theme.of(context).textTheme.titleMedium),
                          const SizedBox(height: 6),
                          Text(i18n.t('catalog.promptDesc'), textAlign: TextAlign.center),
                        ],
                      ),
                    ),
                  )
                : filtered.isEmpty
                    ? Center(child: Text(i18n.t('catalog.noResults')))
                    : ListView.separated(
                        itemCount: filtered.length > 250 ? 250 : filtered.length,
                        separatorBuilder: (_, __) => const Divider(height: 1),
                        itemBuilder: (ctx, i) {
                          final s = filtered[i];
                          final langLabel = i18n.translateCatalogLang(s.languageCode, s.languageName);
                          return SwitchListTile(
                            value: s.isEnrolled,
                            onChanged: (val) async {
                              HapticFeedback.selectionClick();
                              try {
                                await widget.appState.setSubjectEnrolled(s.id, val);
                              } catch (e) {
                                if (context.mounted) {
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                                  );
                                }
                              }
                            },
                            title: Text(s.name, maxLines: 2, overflow: TextOverflow.ellipsis),
                            subtitle: Text(
                              '${s.code} · ${i18n.t('files.yearOrdinal', {'year': s.yearLevel})} · $langLabel\n${s.degree}',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                            ),
                            isThreeLine: true,
                          );
                        },
                      ),
          ),
        ],
      ),
    );
  }
}
