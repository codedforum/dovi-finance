// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script} from "forge-std/Script.sol";
import {IERC20} from "openzeppelin-contracts/contracts/token/ERC20/IERC20.sol";
import {DoviClaim} from "../src/DoviClaim.sol";

contract Deploy is Script {
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    function run() external returns (DoviClaim c) {
        address owner = vm.envAddress("DOVI_OWNER");
        address attester = vm.envAddress("DOVI_ATTESTER");
        address feeRecipient = vm.envAddress("DOVI_FEE_RECIPIENT");
        uint16 feeBps = uint16(vm.envOr("DOVI_FEE_BPS", uint256(100)));
        uint96 minFee = uint96(vm.envOr("DOVI_FEE_MIN_MICRO", uint256(100_000)));
        uint96 minAmount = uint96(vm.envOr("DOVI_MIN_AMOUNT_MICRO", uint256(1_000_000)));
        uint96 perClaim = uint96(vm.envOr("DOVI_CAP_PER_CLAIM_MICRO", uint256(10_000_000)));
        uint96 perDay = uint96(vm.envOr("DOVI_CAP_PER_USER_DAY_MICRO", uint256(50_000_000)));
        uint96 global = uint96(vm.envOr("DOVI_CAP_GLOBAL_MICRO", uint256(500_000_000)));
        vm.startBroadcast();
        c = new DoviClaim(owner, IERC20(USDC), attester, feeRecipient, feeBps, minFee, minAmount, perClaim, perDay, global);
        vm.stopBroadcast();
    }
}
