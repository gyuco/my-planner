/// Utente corrente, nella forma di `GET /auth/me` (API_CONTRACT.md §2).
class AuthUser {
  const AuthUser({
    required this.id,
    required this.email,
    required this.firstName,
    required this.lastName,
    required this.role,
    required this.projectIds,
    this.avatarVersion,
  });

  factory AuthUser.fromJson(Map<String, Object?> json) => AuthUser(
        id: json['id'] as String,
        email: json['email'] as String,
        firstName: json['firstName'] as String? ?? '',
        lastName: json['lastName'] as String? ?? '',
        role: json['role'] as String,
        projectIds: (json['projectIds'] as List?)?.cast<String>() ?? const [],
        avatarVersion: json['avatarVersion'] as int?,
      );

  final String id;
  final String email;
  final String firstName;
  final String lastName;

  /// `admin` oppure `manager`.
  final String role;
  final List<String> projectIds;
  final int? avatarVersion;

  bool get isAdmin => role == 'admin';

  String get displayName {
    final name = '$firstName $lastName'.trim();
    return name.isEmpty ? email : name;
  }
}
