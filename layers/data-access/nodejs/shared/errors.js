/** PORT_CONTRACTS.md 1절 · #115. 계약 테스트와 어댑터가 공유하는 오류다. */
class StoreError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = this.constructor.name;
  }
}

/** 입력이 포트 계약을 어김(허용되지 않은 필드, 잘못된 시각 등). */
class ValidationError extends StoreError {}

/** 같은 ID에 다른 내용이 들어옴(멱등 키 충돌). */
class ConflictError extends StoreError {}

/** 바꾸려는 대상이 없음. */
class NotFoundError extends StoreError {}

/** 저장된 데이터가 도메인 객체로 바꿀 수 없는 모양임(읽을 때 검사 실패). */
class DataIntegrityError extends StoreError {}

module.exports = {
  StoreError,
  ValidationError,
  ConflictError,
  NotFoundError,
  DataIntegrityError,
};
