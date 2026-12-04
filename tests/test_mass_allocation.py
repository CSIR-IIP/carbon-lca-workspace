import os
import unittest
from types import SimpleNamespace

from starlette.requests import Request

os.environ["LCA_DATABASE_URL"] = "sqlite://"

import main


class MassAllocationTests(unittest.TestCase):
    def test_selected_outputs_share_all_emissions_by_mass(self):
        inventory = SimpleNamespace(id=1, factor=2.0, factor_unit="kg CO2-eq/kg")
        input_flow = SimpleNamespace(
            id=1,
            direction="input",
            source_flow_id=None,
            is_auto_output=False,
            is_burdened=True,
            amount=5.0,
            inventory=inventory,
        )
        outputs = [
            SimpleNamespace(
                id=2,
                direction="output",
                is_auto_output=False,
                is_burdened=False,
                include_in_mass_allocation=True,
                amount=2.0,
                unit="kg",
                inventory=None,
            ),
            SimpleNamespace(
                id=3,
                direction="output",
                is_auto_output=False,
                is_burdened=False,
                include_in_mass_allocation=True,
                amount=4.0,
                unit="kg",
                inventory=None,
            ),
            SimpleNamespace(
                id=4,
                direction="output",
                is_auto_output=False,
                is_burdened=False,
                include_in_mass_allocation=False,
                amount=3.0,
                unit="kg",
                inventory=None,
            ),
        ]
        process = SimpleNamespace(id=1, order_index=0, flows=[input_flow, *outputs])

        result = main.evaluate_project(SimpleNamespace(processes=[process]))

        self.assertEqual(result.processes[1].alloc_base, 6.0)
        self.assertAlmostEqual(result.flows[2].share, 1 / 3)
        self.assertAlmostEqual(result.flows[3].share, 2 / 3)
        self.assertAlmostEqual(result.flows[2].emission + result.flows[3].emission, 10.0)
        self.assertEqual(result.flows[4].share, 0.0)
        self.assertEqual(result.flows[4].emission, 0.0)
        self.assertEqual(result.flows[4].factor, 0.0)

    def test_new_outputs_are_included_by_default(self):
        payload = main.FlowIn(direction="output")
        self.assertTrue(payload.include_in_mass_allocation)

    def test_last_included_output_cannot_be_excluded_or_deleted(self):
        db = main.SessionLocal()
        try:
            user = main.User(username="allocation-test", role="admin", password_hash="test")
            db.add(user)
            db.flush()
            project = main.Project(name="Allocation test", description="", owner_id=user.id)
            process = main.Process(name="Stage", order_index=0, project=project)
            outputs = [
                main.Flow(
                    process=process,
                    direction="output",
                    name=f"Product {index}",
                    amount=1.0,
                    unit="kg",
                    is_burdened=False,
                    is_reference_product=False,
                    include_in_mass_allocation=True,
                    is_auto_output=False,
                )
                for index in range(2)
            ]
            db.add(project)
            db.commit()
            request = Request({"type": "http", "method": "PUT", "path": "/", "headers": []})
            request.state.user_id = user.id
            request.state.role = "admin"

            updated = main.update_flow(
                outputs[0].id,
                main.FlowUpdate(include_in_mass_allocation=False),
                request,
                db,
            )
            self.assertFalse(updated.include_in_mass_allocation)

            with self.assertRaises(main.HTTPException):
                main.update_flow(
                    outputs[1].id,
                    main.FlowUpdate(include_in_mass_allocation=False),
                    request,
                    db,
                )
            with self.assertRaises(main.HTTPException):
                main.delete_flow(outputs[1].id, request, db)
        finally:
            db.close()


if __name__ == "__main__":
    unittest.main()
