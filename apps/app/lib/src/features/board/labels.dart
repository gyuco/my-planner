import 'package:material_ui/material_ui.dart';

const priorityLabels = {
  'low': 'Bassa',
  'medium': 'Media',
  'high': 'Alta',
  'urgent': 'Urgente',
};

const typeLabels = {
  'bug': 'Bug',
  'feature': 'Funzionalità',
  'analysis': 'Analisi',
};

Color priorityColor(String priority) => switch (priority) {
  'urgent' => const Color(0xFFC62828),
  'high' => const Color(0xFFEF6C00),
  'medium' => const Color(0xFF1565C0),
  _ => const Color(0xFF607D8B),
};

/// Iniziali di un nome ("Ada Lovelace" -> "AL").
String initials(String name) {
  final parts = name
      .trim()
      .split(RegExp(r'\s+'))
      .where((p) => p.isNotEmpty)
      .toList();
  if (parts.isEmpty) return '?';
  if (parts.length == 1) return parts.first.substring(0, 1).toUpperCase();
  return (parts.first.substring(0, 1) + parts.last.substring(0, 1))
      .toUpperCase();
}

/// Data in formato italiano (gg/mm/aaaa), ora locale.
String formatDate(DateTime date) {
  final d = date.toLocal();
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(d.day)}/${two(d.month)}/${d.year}';
}
