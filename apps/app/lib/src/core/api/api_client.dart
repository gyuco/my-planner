import 'dart:convert';

import 'package:http/http.dart' as http;

/// Errore di una chiamata REST. [code] e [message] vengono dall'envelope
/// condiviso `{ "error": { "code", "message" } }` (API_CONTRACT.md §1).
class ApiException implements Exception {
  const ApiException({
    required this.status,
    this.code,
    this.message,
    this.isNetworkError = false,
  });

  const ApiException.network()
    : status = 0,
      code = null,
      message = null,
      isNetworkError = true;

  /// Status HTTP; 0 quando il server non e' stato raggiunto.
  final int status;
  final String? code;
  final String? message;
  final bool isNetworkError;

  @override
  String toString() => 'ApiException($status, $code, $message)';
}

/// Client minimo per la REST API di My Planner.
class ApiClient {
  ApiClient({required String baseUrl, http.Client? httpClient})
    : _baseUrl = baseUrl.endsWith('/')
          ? baseUrl.substring(0, baseUrl.length - 1)
          : baseUrl,
      _http = httpClient ?? http.Client();

  final String _baseUrl;

  /// URL base della REST API, senza `/` finale.
  String get baseUrl => _baseUrl;
  final http.Client _http;

  Future<Object?> get(String path, {String? token}) =>
      _send('GET', path, token: token);

  Future<Object?> post(String path, {Object? body, String? token}) =>
      _send('POST', path, body: body, token: token);

  Future<Object?> put(String path, {Object? body, String? token}) =>
      _send('PUT', path, body: body, token: token);

  Future<Object?> _send(
    String method,
    String path, {
    Object? body,
    String? token,
  }) async {
    final request = http.Request(method, Uri.parse('$_baseUrl$path'));
    if (token != null) request.headers['Authorization'] = 'Bearer $token';
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    final http.Response response;
    try {
      response = await http.Response.fromStream(await _http.send(request));
    } on Exception {
      // ClientException, TLS, timeout: il server non e' stato raggiunto.
      throw const ApiException.network();
    }

    final decoded = _decode(response.body);
    if (response.statusCode >= 200 && response.statusCode < 300) {
      return decoded;
    }
    final error = decoded is Map ? decoded['error'] : null;
    throw ApiException(
      status: response.statusCode,
      code: error is Map ? error['code'] as String? : null,
      message: error is Map ? error['message'] as String? : null,
    );
  }

  static Object? _decode(String body) {
    if (body.isEmpty) return null;
    try {
      return jsonDecode(body);
    } on FormatException {
      return null;
    }
  }
}
