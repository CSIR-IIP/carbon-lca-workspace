import os
import unittest

from starlette.requests import Request

os.environ["LCA_DATABASE_URL"] = "sqlite://"

import main


def admin_request(user_id, role="admin"):
    request = Request({"type": "http", "method": "DELETE", "path": "/", "headers": []})
    request.state.user_id = user_id
    request.state.role = role
    return request


class WorkerAccountTests(unittest.TestCase):
    def test_deleting_worker_transfers_their_projects_to_admin(self):
        db = main.SessionLocal()
        admin = main.User(username="delete-test-admin", role="admin", password_hash="test")
        worker = main.User(username="delete-test-worker", role="worker", password_hash="test")
        try:
            db.add_all([admin, worker])
            db.flush()
            admin_id = admin.id
            worker_id = worker.id
            project = main.Project(name="Worker study", owner_id=worker.id)
            db.add(project)
            db.commit()
            project_id = project.id

            result = main.delete_worker(worker.username, admin_request(admin.id), db)

            self.assertEqual(result, {"username": "delete-test-worker", "transferred_projects": 1})
            self.assertIsNone(db.get(main.User, worker_id))
            self.assertEqual(db.get(main.Project, project_id).owner_id, admin_id)
        finally:
            db.rollback()
            db.query(main.Project).filter(main.Project.name == "Worker study").delete()
            db.query(main.User).filter(main.User.username == "delete-test-admin").delete()
            db.commit()
            db.close()

    def test_admin_cannot_delete_admin_account(self):
        db = main.SessionLocal()
        admin = main.User(username="protected-test-admin", role="admin", password_hash="test")
        try:
            db.add(admin)
            db.commit()

            with self.assertRaises(main.HTTPException) as error:
                main.delete_worker(admin.username, admin_request(admin.id), db)

            self.assertEqual(error.exception.status_code, 400)
            self.assertIsNotNone(db.query(main.User).filter_by(username="protected-test-admin").first())
        finally:
            db.rollback()
            db.query(main.User).filter(main.User.username == "protected-test-admin").delete()
            db.commit()
            db.close()

    def test_worker_is_not_authorized_as_admin(self):
        request = admin_request(1, role="worker")

        with self.assertRaises(main.HTTPException) as error:
            main.require_admin(request)

        self.assertEqual(error.exception.status_code, 403)


if __name__ == "__main__":
    unittest.main()
