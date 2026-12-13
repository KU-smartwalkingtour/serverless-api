/** PORT_CONTRACTS.md 1절 · #49 */
/**
 * UserLocationStore의 메모리 구현. activities를 InMemoryWalkLog와 함께 쓰면
 * DynamoDB처럼 위치와 누적 거리가 한 활동 행에 모인다.
 */
const { ValidationError } = require('../../shared/errors');

class InMemoryUserLocationStore {
  /** @param {{ activities?: Map<string, object> }} options */
  constructor({ activities = new Map() } = {}) {
    this.activities = activities;
  }

  async updateCoordinates({ userId, latitude, longitude, at }) {
    if (typeof userId !== 'string' || userId === '') {
      throw new ValidationError('userId is required');
    }
    const row = this.activities.get(userId);
    this.activities.set(userId, { ...row, user_id: userId, latitude, longitude, updated_at: at });
  }
}

module.exports = { InMemoryUserLocationStore };
